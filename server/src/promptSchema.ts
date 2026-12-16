export const withoutNumericBounds = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutNumericBounds);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => key === "minimum" || key === "maximum" ? [] : [[key, withoutNumericBounds(child)]]));
};
