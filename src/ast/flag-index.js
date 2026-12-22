const escapeRegExp = (text) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, String.raw`\$&`);

/** Whether an id cannot be an ordinary word, so that finding it in any text means the flag. */
export const isDistinctiveId = (id) => /[^A-Za-z]/.test(id);

function isAsciiAlnum(character) {
  return (
    (character >= 'a' && character <= 'z') ||
    (character >= 'A' && character <= 'Z') ||
    (character >= '0' && character <= '9')
  );
}

function toCamelCase(id) {
  let result = '';
  let separator = '';
  for (const character of id) {
    if (isAsciiAlnum(character)) {
      result += separator ? character.toUpperCase() : character;
      separator = '';
    } else {
      separator += character;
    }
  }
  return result + separator;
}

/** Answers "which flags could this piece of source text refer to?" */
export class FlagIndex {
  #aliases;
  #tokens;

  /**
   * @param {string[]} ids flag ids
   * @param {string[]} accessors names of the functions and objects flags are read through
   */
  constructor(ids, accessors) {
    this.ids = ids;
    this.accessors = new Set(accessors);
    this.idSet = new Set(ids);
    this.#aliases = ids.map((id) => [toCamelCase(id), id]).filter(([alias, id]) => alias !== id);
    this.#tokens = ids.map((id) => [new RegExp(String.raw`(?<![\w-])${escapeRegExp(id)}(?![\w-])`), id]);
  }

  has(id) {
    return this.idSet.has(id);
  }

  /** SDKs such as LaunchDarkly's React client expose `new-checkout` as `newCheckout`. */
  idsForAlias(name) {
    return this.#aliases.filter(([alias]) => alias === name).map(([, id]) => id);
  }

  /** Finds ids standing as whole words inside a longer key, path or URL. */
  idsWithin(text) {
    return this.#tokens.filter(([token]) => token.test(text)).map(([, id]) => id);
  }

  /** Matches a partly known string, given as text with null for each unknown part. */
  idsMatching(parts) {
    const source = parts.map((part) => (part === null ? '.*' : escapeRegExp(part))).join('');
    const pattern = new RegExp(`^${source}$`, 's');
    return this.ids.filter((id) => pattern.test(id));
  }
}
