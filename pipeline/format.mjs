// pollinator formatter: turn a raw agent transcript into a readable forge
// comment. The final answer leads; the tool trace collapses into <details>.
const MAX_FINAL = 52000;
const MAX_ACTIVITY = 12000;

export function stripAnsi(s) {
  return String(s || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

const HEADER = /^>\s*([^\u00b7\u2022\n]+?)\s*[\u00b7\u2022]\s*(.+?)\s*$/;
const TOOL_START = /^(\$ |\u2190 |\u2192 |\u2699 |\u270e |# Tool\b)/;

/** Split an opencode transcript into { role, model, body } steps. */
export function parseSteps(raw) {
  const text = stripAnsi(raw).replace(/\r\n/g, '\n');
  const steps = [];
  let cur = null;
  for (const line of text.split('\n')) {
    const m = HEADER.exec(line);
    if (m) {
      if (cur) steps.push(cur);
      cur = { role: m[1].trim().toLowerCase(), model: m[2].trim(), lines: [] };
      continue;
    }
    if (cur) cur.lines.push(line);
    else if (line.trim()) {
      // Text before the first header: treat as an unnamed step body.
      cur = { role: 'agent', model: '', lines: [line] };
    }
  }
  if (cur) steps.push(cur);
  return steps
    .map((s) => ({ role: s.role, model: s.model, body: s.lines.join('\n').trim() }))
    .filter((s) => s.body);
}

function isActivity(body) {
  const first = body.split('\n').find((l) => l.trim());
  return !!first && TOOL_START.test(first.trim());
}

function fenceFor(text) {
  let run = 3;
  for (const m of text.matchAll(/`+/g)) run = Math.max(run, m[0].length + 1);
  return '`'.repeat(run);
}

function titleFor(role) {
  return { coder: 'Coder', reviewer: 'Review', summarizer: 'Summary' }[role] || 'Agent';
}

function itemFor(job) {
  const n = job?.number;
  if (!n) return '';
  return job.event === 'pull_request' ? `PR #${n}` : `Issue #${n}`;
}

/** Build one readable markdown comment from a transcript and job metadata. */
export function formatComment({ role, job = {}, transcript = '', publicUrl = '' }) {
  const steps = parseSteps(transcript);
  const base = String(publicUrl || '').replace(/\/+$/, '');
  const linkFix = (s) =>
    base ? s.replace(/https?:\/\/(?:localhost|127\.0\.0\.1|forgejo)(?::3000)?/g, base) : s;
  const model = [...steps].reverse().find((s) => s.model)?.model || '';
  const prose = steps.filter((s) => !isActivity(s.body));
  const activity = steps.filter((s) => isActivity(s.body));
  const lenses = (job.labels || [])
    .filter((l) => l.startsWith('lens/'))
    .map((l) => l.slice('lens/'.length));

  const out = [];
  const item = itemFor(job);
  out.push(`### ${titleFor(role)}${item ? ` \u00b7 ${item}` : ''}`);
  const meta = [role, model].filter(Boolean).join(' \u00b7 ');
  if (meta) out.push(`*${meta}*`);
  if (role === 'reviewer' && lenses.length) out.push(`*Lenses: ${lenses.join(', ')}*`);
  out.push('');

  let final = prose.length ? linkFix(prose[prose.length - 1].body) : '';
  if (final) {
    out.push(final.length > MAX_FINAL ? final.slice(0, MAX_FINAL) + '\n\n_(trimmed)_' : final);
  } else if (activity.length) {
    out.push('_No final response in the transcript._');
  }

  if (activity.length) {
    let trace = activity
      .map((s) => {
        const h = s.model ? `> ${s.role} \u00b7 ${s.model}` : '';
        return [h, s.body].filter(Boolean).join('\n');
      })
      .join('\n\n');
    trace = linkFix(trace);
    if (trace.length > MAX_ACTIVITY) trace = trace.slice(0, MAX_ACTIVITY) + '\n... (trimmed)';
    const fence = fenceFor(trace);
    out.push(
      '',
      '<details>',
      `<summary>Activity (${activity.length} step${activity.length === 1 ? '' : 's'})</summary>`,
      '',
      fence + 'text',
      trace,
      fence,
      '',
      '</details>'
    );
  }

  if (!steps.length) {
    const plain = linkFix(stripAnsi(transcript).trim());
    if (plain) out.push(plain.length > MAX_FINAL ? plain.slice(0, MAX_FINAL) + '\n\n_(trimmed)_' : plain);
  }

  return out.join('\n').trim();
}
