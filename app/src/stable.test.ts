import { expect, test } from "nsh/test";
import { reuse } from "./stable";

test("keeps unchanged items and takes changed or new ones", () => {
  const a = { id: "a", n: 1, nested: { body: "hi", tags: ["x"] } };
  const b = { id: "b", n: 1, nested: { body: "old", tags: ["x"] } };
  const next = reuse(
    [a, b],
    [
      { id: "a", n: 1, nested: { body: "hi", tags: ["x"] } },
      { id: "b", n: 1, nested: { body: "new", tags: ["x"] } },
      { id: "c", n: 1, nested: { body: "c", tags: [] } },
    ],
    (x) => x.id,
  );
  expect(next[0]).toBe(a);
  expect(next[1]).not.toBe(b);
  expect(next[1].nested.body).toBe("new");
  expect(next[2].id).toBe("c");
});
