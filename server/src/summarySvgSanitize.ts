import { decodeXmlEntities } from "./xmlEntities.ts";
const ALLOWED_TAGS = new Set([
  "svg",
  "g",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "path",
  "text",
  "tspan",
  "defs",
  "linearGradient",
  "radialGradient",
  "stop",
  "marker",
  "clipPath",
  "title",
  "desc",
]);

const ALLOWED_ATTRS = new Set([
  "id",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "dx",
  "dy",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "width",
  "height",
  "d",
  "points",
  "transform",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "opacity",
  "fill-opacity",
  "stroke-opacity",
  "font-size",
  "font-weight",
  "font-family",
  "text-anchor",
  "dominant-baseline",
  "viewBox",
  "xmlns",
  "offset",
  "stop-color",
  "stop-opacity",
  "clip-path",
  "marker-start",
  "marker-mid",
  "marker-end",
  "markerWidth",
  "markerHeight",
  "refX",
  "refY",
  "orient",
]);

const XML_NS = "http://www.w3.org/2000/svg";

const escapeXml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const escapeAttr = (text: string): string => escapeXml(text).replaceAll('"', "&quot;");

const findTagEnd = (source: string, start: number): number => {
  let quote: string | undefined;
  for (let index = start + 1; index < source.length; index++) {
    const char = source[index]!;
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ">") {
      return index;
    }
  }
  return -1;
};

type ParsedTag = {
  readonly closing: boolean;
  readonly selfClosing: boolean;
  readonly name: string;
  readonly attrs: ReadonlyArray<readonly [string, string]>;
};

type Cursor = { index: number };

const skipSpaces = (source: string, at: Cursor) => {
  while (at.index < source.length && /\s/.test(source[at.index]!)) at.index++;
};

const readAttrValue = (source: string, at: Cursor): string | undefined => {
  const quote = source[at.index];
  if (quote === '"' || quote === "'") {
    const end = source.indexOf(quote, at.index + 1);
    if (end < 0) return undefined;
    const raw = source.slice(at.index + 1, end);
    at.index = end + 1;
    return raw;
  }
  const match = /^[^\s>]+/.exec(source.slice(at.index));
  if (match === null) return undefined;
  at.index += match[0]!.length;
  return match[0]!;
};

const readAttr = (source: string, at: Cursor): readonly [string, string] | undefined => {
  skipSpaces(source, at);
  const name = /^[^\s=/>]+/.exec(source.slice(at.index))?.[0];
  if (name === undefined) return undefined;
  at.index += name.length;
  skipSpaces(source, at);
  if (source[at.index] !== "=") return undefined;
  at.index++;
  skipSpaces(source, at);
  const raw = readAttrValue(source, at);
  return raw === undefined ? undefined : [name, decodeXmlEntities(raw)];
};

const parseAttrs = (source: string): ParsedTag["attrs"] | undefined => {
  const attrs: Array<readonly [string, string]> = [];
  const at = { index: 0 };
  while (at.index < source.length) {
    skipSpaces(source, at);
    if (at.index >= source.length) break;
    const attr = readAttr(source, at);
    if (attr === undefined) return undefined;
    attrs.push(attr);
  }
  return attrs;
};

const parseTag = (raw: string): ParsedTag | undefined => {
  if (!raw.startsWith("<") || !raw.endsWith(">")) return undefined;
  let body = raw.slice(1, -1).trim();
  if (body === "" || body.startsWith("!") || body.startsWith("?")) return undefined;
  const closing = body.startsWith("/");
  if (closing) body = body.slice(1).trim();
  const selfClosing = !closing && body.endsWith("/");
  if (selfClosing) body = body.slice(0, -1).trimEnd();
  const nameMatch = /^[^\s/>]+/.exec(body);
  if (nameMatch === null) return undefined;
  const name = nameMatch[0]!;
  const rest = body.slice(name.length);
  if (closing && rest.trim() !== "") return undefined;
  const attrs = closing ? [] : parseAttrs(rest);
  return attrs === undefined ? undefined : { closing, selfClosing, name, attrs };
};

const badValue = (name: string, value: string): boolean => {
  if (name === "xmlns") return value !== XML_NS;
  if (/(?:javascript|vbscript|data|file|blob|https?)\s*:/i.test(value)) return true;
  // CSS escapes and incomplete functions can be normalized by the renderer.
  if (value.includes("\\") || value.includes("/*")) return true;
  return /url\s*\(/i.test(value) && !/^url\s*\(\s*(["']?)#[-_.\w]+\1\s*\)$/i.test(value);
};

const numericAttribute = (attrs: ParsedTag["attrs"], name: string): number | undefined => {
  const value = attrs.find(([key]) => key === name)?.[1];
  if (value === undefined || !/^\d+(?:\.\d+)?$/.test(value)) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
};

type SanitizeState = {
  readonly output: string[];
  readonly stack: string[];
  rootSeen: boolean;
  rootClosed: boolean;
};

const appendText = (state: SanitizeState, text: string): boolean => {
  if (text === "") return true;
  if (!state.rootSeen || state.rootClosed) return false;
  state.output.push(escapeXml(decodeXmlEntities(text)));
  return true;
};

const validRoot = (tag: ParsedTag): boolean => {
  const width = numericAttribute(tag.attrs, "width");
  const height = numericAttribute(tag.attrs, "height");
  return width !== undefined && height !== undefined && width <= 2000 && height <= 5000;
};

const renderAttrs = (tag: ParsedTag): string | undefined => {
  const attrs: string[] = [];
  const seen = new Set<string>();
  let hasXmlns = false;
  for (const [name, value] of tag.attrs) {
    if (seen.has(name) || !ALLOWED_ATTRS.has(name) || name.startsWith("on") || badValue(name, value)) return undefined;
    seen.add(name);
    if (name === "xmlns") hasXmlns = true;
    attrs.push(`${name}="${escapeAttr(value)}"`);
  }
  if (tag.name === "svg" && !hasXmlns) attrs.unshift(`xmlns="${XML_NS}"`);
  return attrs.length === 0 ? "" : ` ${attrs.join(" ")}`;
};

const validateOpenPosition = (state: SanitizeState, tag: ParsedTag): boolean => {
  if (state.stack.length > 0) return tag.name !== "svg";
  if (state.rootSeen || tag.name !== "svg") return false;
  state.rootSeen = true;
  return validRoot(tag);
};

const appendOpenTag = (state: SanitizeState, tag: ParsedTag): boolean => {
  if (!validateOpenPosition(state, tag)) return false;
  const attrs = renderAttrs(tag);
  if (attrs === undefined) return false;
  state.output.push(`<${tag.name}${attrs}${tag.selfClosing ? "/>" : ">"}`);
  if (!tag.selfClosing) state.stack.push(tag.name);
  return true;
};

const appendClosingTag = (state: SanitizeState, tag: ParsedTag): boolean => {
  if (state.stack.pop() !== tag.name) return false;
  state.output.push(`</${tag.name}>`);
  if (state.stack.length === 0) state.rootClosed = true;
  return true;
};

const appendTag = (state: SanitizeState, raw: string): boolean => {
  const tag = parseTag(raw);
  if (tag === undefined || !ALLOWED_TAGS.has(tag.name) || state.rootClosed) return false;
  return tag.closing ? appendClosingTag(state, tag) : appendOpenTag(state, tag);
};

export const sanitizeSummarySvg = (input: string): string | undefined => {
  const source = input.trim().replace(/^\uFEFF/, "");
  if (!source.startsWith("<") || /<\s*(?:!|\?)/i.test(source)) return undefined;
  const state: SanitizeState = { output: [], stack: [], rootSeen: false, rootClosed: false };
  let index = 0;

  while (index < source.length) {
    const lt = source.indexOf("<", index);
    if (!appendText(state, lt < 0 ? source.slice(index) : source.slice(index, lt))) return undefined;
    if (lt < 0) break;
    const end = findTagEnd(source, lt);
    if (end < 0 || !appendTag(state, source.slice(lt, end + 1))) return undefined;
    index = end + 1;
  }

  if (!state.rootSeen || state.stack.length !== 0) return undefined;
  const svg = state.output.join("");
  // XML 1.0 Char, after decoding numeric references in text and attributes.
  if (/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(svg)) return undefined;
  return svg + "\n";
};
