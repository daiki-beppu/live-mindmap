import { Predicate } from "effect";

const mapSchemaRecord = (value: unknown): Record<string, unknown> | undefined =>
  Predicate.isObject(value)
    ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, toStrictJsonSchema(child)]))
    : undefined;

export const toStrictJsonSchema = (node: unknown): unknown => {
  if (!Predicate.isObject(node)) return node;
  const record: Record<string, unknown> = { ...node };
  const properties = mapSchemaRecord(record.properties);
  if (properties !== undefined) record.properties = properties;
  const defs = mapSchemaRecord(record.$defs);
  if (defs !== undefined) record.$defs = defs;
  if (Array.isArray(record.anyOf)) record.anyOf = record.anyOf.map(toStrictJsonSchema);
  if (record.items !== undefined) record.items = toStrictJsonSchema(record.items);
  if (record.type === "object") {
    record.required = Object.keys(properties ?? {});
    record.additionalProperties = false;
  }
  return record;
};
