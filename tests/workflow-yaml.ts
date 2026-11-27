// Test-local reader for the workflow's deliberately small YAML subset.
// Two-space block maps/lists, scalars, comments, literal blocks and empty maps.
// Unsupported syntax fails closed; this is not a general YAML implementation.
export function readWorkflowYaml(source: string): any {
  if (source.includes('\t')) throw new Error('Tabs are forbidden');
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  type Token = { indent: number; text: string; literal?: string };
  const tokens: Token[] = [];
  function uncomment(text: string): string {
    let quote = '';
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (quote === '"' && c === '\\') { i++; continue; }
        if (c === quote) {
          if (quote === "'" && text[i + 1] === "'") { i++; continue; }
          quote = '';
        }
      } else if ((c === '"' || c === "'") && (i === 0 || /\s/.test(text[i - 1]))) quote = c;
      else if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).trimEnd();
    }
    if (quote) throw new Error('Unclosed quote');
    return text.trimEnd();
  }
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent % 2) throw new Error('Bad indentation');
    const token: Token = { indent, text: uncomment(raw.trimStart()) };
    if (/: \|$/.test(token.text)) {
      const body: string[] = [];
      while (i + 1 < lines.length) {
        const next = lines[i + 1];
        if (!next.trim()) { body.push(''); i++; continue; }
        const spaces = next.length - next.trimStart().length;
        if (spaces <= indent) break;
        if (spaces < indent + 2) throw new Error('Bad literal indentation');
        body.push(next.slice(indent + 2)); i++;
      }
      token.literal = body.join('\n').replace(/\n*$/, '\n');
    }
    tokens.push(token);
  }
  function scalar(text: string): any {
    if (text === '{}') return {};
    if (text.startsWith('"')) {
      const value = JSON.parse(text);
      if (typeof value !== 'string') throw new Error('Expected quoted scalar');
      return value;
    }
    if (text.startsWith("'")) {
      if (!/^'(?:[^']|'')*'$/.test(text)) throw new Error('Bad quoted scalar');
      return text.slice(1, -1).replace(/''/g, "'");
    }
    if (text === 'true' || text === 'false') return text === 'true';
    if (/^-?\d+$/.test(text)) return Number(text);
    if (!text || /^[\[\]{}&*!>|]/.test(text) || /:\s/.test(text)) throw new Error('Unsupported scalar');
    return text;
  }
  let pos = 0;
  function block(indent: number): any {
    if (!tokens[pos] || tokens[pos].indent !== indent) throw new Error('Bad indentation');
    const list = tokens[pos].text.startsWith('- ');
    const result: any = list ? [] : {};
    while (pos < tokens.length && tokens[pos].indent >= indent) {
      const token = tokens[pos];
      if (token.indent !== indent) throw new Error('Bad indentation');
      if (list) {
        if (!token.text.startsWith('- ')) throw new Error('Mixed map and list');
        const rest = token.text.slice(2);
        if (/^[\w-]+:(?: |$)/.test(rest)) {
          // The first map entry shares the sequence marker's line.
          tokens[pos] = { ...token, indent: indent + 2, text: rest };
          result.push(block(indent + 2));
        } else { pos++; result.push(scalar(rest)); }
      } else {
        const match = /^([\w-]+):(?: (.*))?$/.exec(token.text);
        if (!match) throw new Error('Expected map entry');
        const [, key, value] = match;
        if (Object.hasOwn(result, key)) throw new Error('Duplicate map key');
        pos++;
        if (value === '|') result[key] = token.literal;
        else if (value !== undefined && value !== '') result[key] = scalar(value);
        else result[key] = block(indent + 2);
      }
    }
    return result;
  }
  const result = block(0);
  if (pos !== tokens.length) throw new Error('Unconsumed YAML');
  return result;
}
