import { Predicate, Schema, SchemaIssue } from "effect";
import { InvalidLogEvent, LogEvent } from "./session.ts";

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();
const oneLine = (text: string) => text.replaceAll(/\r?\n/g, " ");

const schemaFor = (type: string) => LogEvent.members.find((schema) => schema.fields.type.literal === type);

const issueText = ({ message, path }: { readonly message: string; readonly path?: readonly unknown[] | undefined }) => {
  if (path === undefined || path.length === 0) return message;
  const keys = path.map((segment) => Predicate.isObject(segment) && "key" in segment ? String(segment.key) : String(segment)).join(".");
  return `${keys}: ${message}`;
};

const reasonOf = (error: unknown) =>
  error instanceof Schema.SchemaError
    ? oneLine(formatIssues(error.issue).issues.map(issueText).join(" / "))
    : error instanceof Error ? error.message : String(error);

export const decodeKnownLogEvent = (event: unknown, index: number): LogEvent | undefined => {
  const invalid = (reason: string): never => {
    throw new InvalidLogEvent({ index, reason });
  };
  if (!Predicate.isObject(event) || Array.isArray(event) || !Predicate.isString(event.type)) return undefined;
  const schema = schemaFor(event.type);
  if (schema === undefined) return undefined;
  try {
    return Schema.decodeUnknownSync(schema)(event);
  } catch (error) {
    return invalid(reasonOf(error));
  }
};
