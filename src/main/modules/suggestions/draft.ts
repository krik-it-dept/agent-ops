// The skill skeleton Make a skill writes, and the message the owner may copy
// for a bot. Built only from the suggestion's cleaned titles, done-means and
// proofs; a bot finishes the skill and commits it to agent-skills.

import type { Suggestion } from '../../../shared/contracts';

const yamlString = (text: string) => JSON.stringify(text);

export function draftText(s: Suggestion, name: string, now: Date): string {
  const day = now.toISOString().slice(0, 10);
  const seen =
    s.from === 'items'
      ? `seen ${s.sources.length} times in the last 30 days`
      : `seen in ${s.sources.length} plans in the last 30 days`;
  const lines = [
    '---',
    `name: ${name}`,
    `description: ${yamlString(`TODO: say in one line when to use this skill. Work like "${s.topic}" (${seen}).`)}`,
    '---',
    '',
    `# ${s.topic}`,
    '',
    `> Draft written by Agent Ops on ${day} from repeated work (${seen}).`,
    '> A bot finishes it and commits it to agent-skills. Agent Ops does not install it.',
    '',
    '## When to use',
    '',
    'TODO: describe the request that should load this skill. It came up as:',
    '',
    ...s.sources.map(
      (src) =>
        `- ${src.ref}: ${src.title}${src.owner ? ` (${src.owner}, ${src.at.slice(0, 10)})` : ` (${src.at.slice(0, 10)})`}`,
    ),
    '',
  ];
  if (s.variants.length)
    lines.push(
      '## Variants',
      '',
      'TODO: decide whether the skill covers each of these, or takes them as a parameter:',
      '',
      ...s.variants.map((v) => `- ${v.topic} (${v.refs.join(', ')})`),
      '',
    );
  const doneMeans = s.sources.filter((src) => src.doneMeans);
  if (doneMeans.length)
    lines.push(
      '## What "done" meant',
      '',
      ...doneMeans.map((src) => `- ${src.ref}: ${src.doneMeans}`),
      '',
    );
  const proofs = s.sources.flatMap((src) =>
    src.proofs.map(
      (p) => `- ${src.ref} ${p.kind}: ${p.ref}${p.note ? ` (${p.note})` : ''}`,
    ),
  );
  if (proofs.length)
    lines.push('## Proof that was attached', '', ...proofs, '');
  lines.push(
    '## Steps',
    '',
    '1. TODO: the first step, with the exact command or file.',
    '2. TODO',
    '',
    '## Check before saying done',
    '',
    '- TODO: how to prove the result (test, screenshot, live URL or review), then log it with `agent-ops.exe --proof`.',
    '',
  );
  return lines.join('\n');
}

/** The message the owner may paste to a bot. The app only copies it. */
export function botMessage(s: Suggestion, name: string, path: string): string {
  return [
    `Agent Ops found repeated work with no skill for it: ${s.text}.`,
    `It wrote a skill draft at ${path}.`,
    `Please finish the draft (when to use it, the steps, how to check the result), save it as agent-skills/skills/${name}/SKILL.md, add a CHANGELOG line with the reason, commit it, and tell me when it is done.`,
  ].join('\n');
}
