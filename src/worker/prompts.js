const bullets = (items) => items.map((item) => `- ${item}`).join('\n');

function rules(files) {
  const allowed = files.map((file) => `  - ${file}`).join('\n');
  return `Hard rules. A program checks every one of them after you finish, and rejects the change if one is broken:
- Edit only these files:
${allowed}
- Do not touch flags.json. It has already been updated.
- In test files you may only delete code. Delete a test only if it covers nothing but the losing branch.
- Never rewrite, weaken or add an assertion. Tests of surviving behaviour must stay word for word.
- If a surviving test fails because of the removal, leave it failing and say so. Do not work around it.
- Do not commit, push, switch branches or install packages.`;
}

function section(title, items) {
  return items.length > 0 ? `\n\n${title}\n${bullets(items)}` : '';
}

export function surgeryPrompt({ flagId, winningValue, files, references, lessons = [], failure = null }) {
  const places = references.map(({ file, line }) => `${file}:${line}`);
  return `Remove the stale feature flag ${flagId} from this repository. Its value is permanently ${winningValue}.

1. Replace every lookup of ${flagId} with the literal value ${winningValue}, then simplify the code around it.
2. Delete the branch that can no longer run, and any helper, constant or import that nothing uses afterwards.
3. Delete the tests that cover only the deleted branch.
4. Leave no mention of ${flagId} in any file, comments and test titles included.
5. Keep all other behaviour and formatting as it is.

The flag is referenced at:
${bullets(places)}

${rules(files)}${section('An earlier attempt was rejected and undone. Avoid these problems:', failure?.details ?? [])}${section('Lessons from flags that were blocked before:', lessons)}
`;
}

export function repairPrompt({ flagId, files, failure }) {
  return `The feature flag ${flagId} was removed on this branch, but the quality gate rejected the result. Fix these problems with the smallest change that works:
${bullets(failure.details)}

The code must not become more complex than it is now. Do not bring ${flagId} back.

${rules(files)}
`;
}
