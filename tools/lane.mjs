'use strict';

// Domain: waking lanes.
// Miri routes covered: the per-bot lane runner (miri-lane@<bot>, miri-poll@<bot>).
//
// WHY THIS EXISTS: the old framework woke each bot with a host-side systemd lane that shelled a
// CLI on a timer. Kikx already has the durable primitive for that - a recurring timer on the
// scheduled-frame queue, which survives restarts, re-arms itself before dispatch, and delivers a
// prompt to a named agent - but it can only be armed from INSIDE the session that will be woken.
// That is a chicken-and-egg problem during migration: a bot that has never run a turn cannot arm
// its own first timer.
//
// So this tool is the operator's hand: it arms the same recurring timer in ANOTHER session, on
// that session's behalf, using core's own armRecurringTimer rather than a second scheduler. The
// wake it creates is indistinguishable from one the bot armed itself, which is the point - there
// is one mechanism, not two.

function frameRuntime(context) {
  const runtime = context?.frameRuntime
    || context?.services?.frameRuntime
    || context?.services?.context?.require?.('frameRuntime');
  if (!runtime) throw new Error('lane tools require frameRuntime');
  return runtime;
}

const RULE_SCHEMA = {
  type: 'object',
  properties: {
    every: { type: 'integer', minimum: 1, description: 'Interval count, used with unit.' },
    unit: { type: 'string', enum: ['minutes', 'hours', 'days', 'weeks'] },
    at: { type: 'string', description: 'HH:MM for a daily/weekly rule.' },
    weekday: { type: 'integer', minimum: 0, maximum: 6, description: '0 = Sunday, for weekly rules.' },
    timezone: { type: 'string', description: 'IANA timezone, e.g. America/Phoenix.' },
  },
  additionalProperties: false,
};

export function registerTools({ PluginInterface }) {
  class ScheduleLaneTool extends PluginInterface {
    static pluginID = 'miri';
    static featureName = 'schedule_lane';
    static displayName = 'Arm a waking lane in another session';
    static description = 'Create the durable recurring wake a bot lane needs, in a session other than the caller\'s. Uses the core recurring-timer queue, so the timer survives restarts and re-arms itself. Requires an explicit target session and agent.';
    static version = '0.1.0';
    // It writes a durable schedule into someone else's session, which is authority-shaped.
    static riskLevel = 'high';
    static inputSchema = {
      type: 'object',
      required: ['session', 'agent', 'prompt', 'rule'],
      properties: {
        session: { type: 'string', description: 'Target Kikx session id to wake.' },
        agent: { type: 'string', description: 'Agent id to wake inside that session (the timer is dispatched to a name, not to "whoever").' },
        prompt: { type: 'string', description: 'The instruction delivered on every wake - written to the bot, not about it.' },
        rule: RULE_SCHEMA,
        timezone: { type: 'string', description: 'Shorthand for rule.timezone.' },
        timerID: { type: 'string', description: 'Stable id so arming twice replaces rather than duplicates.' },
        limit: { type: 'integer', minimum: 1, description: 'Optional maximum number of fires.' },
      },
      additionalProperties: false,
    };

    async _execute(params = {}) {
      const sessionID = String(params.session || '').trim();
      const agentID = String(params.agent || '').trim();
      const prompt = String(params.prompt || '').trim();
      if (!sessionID) return { armed: false, reason: 'session is required' };
      if (!agentID) return { armed: false, reason: 'agent is required - a wake with no target is never dispatched' };
      if (!prompt) return { armed: false, reason: 'prompt is required, or the wake has nothing to say' };

      const runtime = frameRuntime(this.context);
      const { armRecurringTimer } = await import('@kikx/core/scheduling/recurring-timer-schedule.mjs')
        .catch(() => import('../../kikx/src/core/scheduling/recurring-timer-schedule.mjs'));
      if (typeof armRecurringTimer !== 'function')
        return { armed: false, reason: 'core does not expose armRecurringTimer here' };

      const now = Number(runtime.clock?.() ?? Date.now());
      // Frame clocks are microseconds; rule math is milliseconds. Core's own schedule tool
      // normalises this the same way, and getting it wrong arms the year 57,000.
      const nowMs = now >= 1e14 ? Math.trunc(now / 1000) : now;

      const rule = params.timezone ? { ...params.rule, timezone: params.timezone } : params.rule;
      const timerID = String(params.timerID || `lane-${sessionID}-${agentID}`).trim();

      const frame = await armRecurringTimer({
        frameRuntime: runtime,
        sessionID,
        targetAgentID: agentID,
        now: nowMs,
        spec: { timerID, rule, limit: params.limit ?? null, prompt },
      });
      if (!frame) return { armed: false, session: sessionID, agent: agentID, reason: 'core refused the rule (no frame built)' };
      return { armed: true, session: sessionID, agent: agentID, timerID, prompt, rule };
    }
  }

  return { 'miri:schedule_lane': ScheduleLaneTool };
}
