import type { MeetingSummary, MeetingSummaryItem, MeetingSummaryTopic, SummaryStyle } from "./core/index.ts";

const WIDTH = 1600;
const MARGIN = 64;
const CARD_GAP = 28;
const CARD_INNER = 34;
const CONTENT_WIDTH = WIDTH - MARGIN * 2;
const CARD_WIDTH = CONTENT_WIDTH;
const TEXT_WIDTH = CARD_WIDTH - CARD_INNER * 2;

export type SummarySvgInput = {
  readonly summary: MeetingSummary;
  readonly title: string;
  readonly style: SummaryStyle;
  readonly startedAt?: string;
  readonly duration?: number;
};

type RenderLine = {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly weight: number;
  readonly color: string;
  readonly text: string;
};

const escapeXml = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const widthUnits = (text: string): number => {
  let units = 0;
  for (const char of text) units += char.charCodeAt(0) < 128 ? 1 : 2;
  return units;
};

const wrapText = (text: string, maxUnits: number): string[] => {
  const output: string[] = [];
  let line = "";
  const push = () => {
    if (line !== "") output.push(line);
    line = "";
  };
  for (const char of text.replaceAll(/\s+/g, " ").trim()) {
    if (widthUnits(line + char) > maxUnits && line !== "") push();
    line += char;
  }
  push();
  return output.length === 0 ? [""] : output;
};

const maxUnits = (width: number, size: number) => Math.max(8, Math.floor(width / (size * 0.56)));

const fmtClock = (seconds: number): string => `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
const fmtDuration = (seconds: number): string => {
  const minutes = Math.round(seconds / 60);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} 時間 ${minutes % 60} 分` : `${minutes} 分`;
};

const fmtDate = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" }).format(date);
};

const itemMeta = (item: MeetingSummaryItem): string => [
  ...(item.at === null ? [] : [fmtClock(item.at)]),
  ...(item.assignee === null ? [] : [`担当 ${item.assignee}`]),
  ...(item.due === null ? [] : [`期限 ${item.due}`]),
].join(" / ");

type Section = { readonly label: string; readonly items: readonly MeetingSummaryItem[]; readonly color: string };

const sectionsOf = (topic: MeetingSummaryTopic, style: SummaryStyle): readonly Section[] => {
  const decisions = { label: "決まったこと", items: topic.decisions, color: "#166534" } as const;
  const todos = { label: "やること", items: topic.todos, color: "#1d4ed8" } as const;
  const unresolved = { label: "未決の論点", items: topic.unresolved, color: "#b45309" } as const;
  const issues = { label: "課題・気がかり", items: topic.issues, color: "#b91c1c" } as const;
  const notes = { label: "背景・進んだこと", items: topic.notes, color: "#525252" } as const;
  if (style === "brief") return [decisions, todos, unresolved, issues];
  if (style === "alerts") return [issues, unresolved, todos, decisions];
  return [decisions, todos, unresolved, issues, notes];
};

type TopicLayout = { readonly topic: MeetingSummaryTopic; readonly height: number; readonly lines: readonly RenderLine[] };

const layoutTopic = (topic: MeetingSummaryTopic, style: SummaryStyle, yOffset: number): TopicLayout => {
  const lines: RenderLine[] = [];
  let y = yOffset + 34;
  const emit = (text: string, x: number, size: number, weight: number, color: string, width: number, gapBefore: number, lineHeight: number) => {
    const wrapped = wrapText(text, maxUnits(width, size));
    y += gapBefore;
    for (const part of wrapped) {
      lines.push({ x, y, size, weight, color, text: part });
      y += lineHeight;
    }
  };
  emit(`${topic.digression ? "脱線: " : ""}${topic.title}`, MARGIN + CARD_INNER, 30, 700, topic.digression ? "#78716c" : "#111827", TEXT_WIDTH, 0, 38);
  for (const section of sectionsOf(topic, style)) {
    if (section.items.length === 0) continue;
    emit(section.label, MARGIN + CARD_INNER, 21, 700, section.color, TEXT_WIDTH, 14, 28);
    for (const item of section.items) {
      const meta = itemMeta(item);
      emit(`• ${item.text}${meta === "" ? "" : `（${meta}）`}`, MARGIN + CARD_INNER + 12, 23, 500, "#1f2937", TEXT_WIDTH - 12, 4, 30);
      if (item.detail !== null) emit(item.detail, MARGIN + CARD_INNER + 34, 20, 400, "#4b5563", TEXT_WIDTH - 34, 0, 26);
    }
  }
  return { topic, height: y - yOffset + 18, lines };
};

export const renderMeetingSummarySvg = ({ summary, title, style, startedAt, duration }: SummarySvgInput): string => {
  const headerLines: RenderLine[] = [];
  let y = 72;
  for (const part of wrapText(title, maxUnits(CONTENT_WIDTH, 42))) {
    headerLines.push({ x: MARGIN, y, size: 42, weight: 750, color: "#111827", text: part });
    y += 52;
  }
  const meta = [
    ...(startedAt === undefined ? [] : [fmtDate(startedAt)]),
    ...(duration === undefined ? [] : [fmtDuration(duration)]),
    `要約タイプ: ${style}`,
  ].join(" ・ ");
  if (meta !== "") {
    headerLines.push({ x: MARGIN, y: y - 8, size: 21, weight: 400, color: "#6b7280", text: meta });
    y += 30;
  }
  if (summary.headline !== null) {
    for (const part of wrapText(summary.headline, maxUnits(CONTENT_WIDTH, 25))) {
      headerLines.push({ x: MARGIN, y: y + 6, size: 25, weight: 600, color: "#374151", text: part });
      y += 34;
    }
    y += 4;
  }

  let cursor = y + 18;
  const visibleTopics = summary.topics.filter((topic) => sectionsOf(topic, style).some((section) => section.items.length > 0));
  const topics = visibleTopics.map((topic) => {
    const laidOut = layoutTopic(topic, style, cursor);
    cursor += laidOut.height + CARD_GAP;
    return laidOut;
  });
  if (topics.length === 0) cursor += 88;
  const footerLines: RenderLine[] = [];
  if (summary.omitted !== null) {
    let footerY = cursor + 10;
    for (const part of wrapText(`省略: ${summary.omitted}`, maxUnits(CONTENT_WIDTH, 20))) {
      footerLines.push({ x: MARGIN, y: footerY, size: 20, weight: 400, color: "#6b7280", text: part });
      footerY += 27;
    }
    cursor = footerY;
  }
  const height = Math.ceil(cursor + 38);
  const cards = topics.map(({ topic, height, lines }) => {
    const firstY = lines[0]?.y ?? 0;
    const cardY = firstY - 34;
    const fill = topic.digression ? "#fafaf9" : "#ffffff";
    const stroke = topic.digression ? "#d6d3d1" : "#e5e7eb";
    return `<g><rect x="${MARGIN}" y="${cardY}" width="${CARD_WIDTH}" height="${height}" rx="22" fill="${fill}" stroke="${stroke}" stroke-width="2"/>${lines.map(lineXml).join("")}</g>`;
  }).join("\n");
  const empty = topics.length === 0
    ? `<text x="${MARGIN}" y="${y + 58}" font-size="24" font-weight="400" fill="#6b7280">要約できる議題はありませんでした</text>`
    : "";
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" font-family="Hiragino Sans, Noto Sans CJK JP, IPA Gothic, sans-serif">`,
    `<rect width="${WIDTH}" height="${height}" fill="#f8fafc"/>`,
    headerLines.map(lineXml).join(""),
    cards,
    empty,
    footerLines.map(lineXml).join(""),
    `</svg>`,
  ].join("\n");
};

const lineXml = (line: RenderLine): string =>
  `<text x="${line.x}" y="${line.y}" font-size="${line.size}" font-weight="${line.weight}" fill="${line.color}">${escapeXml(line.text)}</text>`;
