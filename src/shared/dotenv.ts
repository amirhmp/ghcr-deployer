export interface EnvVar {
  key: string
  value: string
  /** true: taken as is. false: contains ${...} references, which Docker Compose resolves. */
  literal: boolean
}

const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\', $: '$' }
const hasReference = (text: string) => /(^|[^\\])(\\\\)*\$/.test(text)

/** Reads a .env file the way Docker Compose does: comments, `export`, quotes and multi-line values. */
export function parseDotenv(text: string): EnvVar[] {
  const vars = new Map<string, EnvVar>()
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const line = /[ \t]*(?:export[ \t]+)?([^=:\s#]+)[ \t]*[=:][ \t]*(?:'((?:\\'|[^'])*)'[^\n]*|"((?:\\[\s\S]|[^"\\])*)"[^\n]*|([^\n]*))/y
  let at = 0
  while (at < source.length) {
    line.lastIndex = at
    const match = line.exec(source)
    if (match) {
      const [, key, single, double, bare] = match
      if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key!)) throw new Error(`Invalid variable name in .env: ${key}`)
      let value: string
      let literal = true
      if (single !== undefined) {
        value = single.replace(/\\'/g, "'")
      } else {
        let raw = double ?? bare!.replace(/(^|\s)#.*$/, '').trim()
        if (double === undefined && /^["']/.test(raw)) throw new Error(`Unterminated quote in .env: ${key}`)
        if (hasReference(raw)) {
          literal = false
          // Kept in double-quoted form, so it can be written back unchanged.
          value = double ?? raw.replace(/[\\"]/g, '\\$&')
        } else {
          value = double === undefined ? raw : raw.replace(/\\([nrt"\\$])/g, (_, c: string) => ESCAPES[c]!)
        }
      }
      vars.set(key!, { key: key!, value, literal })
      at = line.lastIndex
    } else {
      const rest = source.slice(at, source.indexOf('\n', at) + 1 || source.length).trim()
      if (rest && !rest.startsWith('#')) throw new Error(`Cannot read this .env line: ${rest.split(/[=\s]/)[0]}`)
      at = source.indexOf('\n', at) + 1 || source.length
      continue
    }
    if (source[at] === '\n') at++
  }
  return [...vars.values()]
}

export function formatDotenv(vars: EnvVar[]): string {
  return vars
    .map(({ key, value, literal }) => {
      const body = literal
        ? value.replace(/[\\"$]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r')
        : value.replace(/(?<!\\)((?:\\\\)*)"/g, '$1\\"') // quotes typed into the table
      return `${key}="${body}"\n`
    })
    .join('')
}
