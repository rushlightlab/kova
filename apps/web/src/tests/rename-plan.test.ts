import { describe, expect, it } from "vitest";
import { buildRenamePlan, validateRenamePairs, type RenameRule } from "@kova/shared/rename-plan";
import { diffParts } from "@/components/browser/bulk-rename-dialog";

function replaceRule(overrides: Partial<Extract<RenameRule, { kind: "replace" }>>): RenameRule {
  return {
    kind: "replace",
    find: "",
    replace: "",
    regex: false,
    caseSensitive: true,
    ...overrides,
  };
}

function destKeys(keys: string[], rule: RenameRule, existing?: Set<string>) {
  return buildRenamePlan(keys, rule, existing).rows.map((row) => [row.destKey, row.status]);
}

describe("buildRenamePlan: find & replace", () => {
  it("replaces every literal match in the file name and keeps the folder path", () => {
    expect(destKeys(["img/IMG_1_IMG.jpg"], replaceRule({ find: "IMG", replace: "photo" }))).toEqual(
      [["img/photo_1_photo.jpg", "rename"]],
    );
  });

  it("matches case-insensitively when asked and keeps $ patterns literal", () => {
    const rule = replaceRule({ find: "img", replace: "$&-x", caseSensitive: false });

    expect(destKeys(["IMG.png"], rule)).toEqual([["$&-x.png", "rename"]]);
  });

  it("supports regular expressions with capture groups", () => {
    const rule = replaceRule({ find: "^IMG_(\\d+)", replace: "photo-$1", regex: true });

    expect(destKeys(["a/IMG_42.jpg", "a/other.jpg"], rule)).toEqual([
      ["a/photo-42.jpg", "rename"],
      ["a/other.jpg", "unchanged"],
    ]);
  });

  it("reports an invalid regular expression instead of rows", () => {
    const plan = buildRenamePlan(["a.txt"], replaceRule({ find: "(", regex: true }));

    expect(plan.error).not.toBeNull();
    expect(plan.rows).toEqual([]);
    expect(plan.pairs).toEqual([]);
  });

  it("treats an empty search as no change", () => {
    expect(destKeys(["a.txt"], replaceRule({ find: "" }))).toEqual([["a.txt", "unchanged"]]);
  });
});

describe("buildRenamePlan: prefix, suffix and case", () => {
  it("adds a suffix before the extension by default", () => {
    const rule: RenameRule = {
      kind: "affix",
      prefix: "2026-",
      suffix: "-v2",
      beforeExtension: true,
    };

    expect(destKeys(["docs/report.final.pdf", "docs/README", "docs/.env"], rule)).toEqual([
      ["docs/2026-report.final-v2.pdf", "rename"],
      ["docs/2026-README-v2", "rename"],
      ["docs/2026-.env-v2", "rename"],
    ]);
  });

  it("adds the suffix after the extension when asked", () => {
    const rule: RenameRule = { kind: "affix", prefix: "", suffix: ".bak", beforeExtension: false };

    expect(destKeys(["a.txt"], rule)).toEqual([["a.txt.bak", "rename"]]);
  });

  it("changes only the file name's case", () => {
    expect(destKeys(["Photos/IMG.JPG", "Photos/lower.jpg"], { kind: "case", to: "lower" })).toEqual(
      [
        ["Photos/img.jpg", "rename"],
        ["Photos/lower.jpg", "unchanged"],
      ],
    );
    expect(destKeys(["a/b.txt"], { kind: "case", to: "upper" })).toEqual([["a/B.TXT", "rename"]]);
  });
});

describe("buildRenamePlan: problems", () => {
  it("flags every file that would get the same new name", () => {
    const plan = buildRenamePlan(
      ["a-1.txt", "a-2.txt", "b.txt"],
      replaceRule({ find: "-\\d", regex: true }),
    );

    expect(plan.rows.map((row) => row.status)).toEqual(["duplicate", "duplicate", "unchanged"]);
    expect(plan.counts).toMatchObject({ duplicate: 2, rename: 0 });
    expect(plan.pairs).toEqual([]);
  });

  it("blocks a new name that is another selected file", () => {
    const plan = buildRenamePlan(["a.txt", "b.txt"], replaceRule({ find: "a", replace: "b" }));

    expect(plan.rows[0]).toMatchObject({ destKey: "b.txt", status: "duplicate" });
  });

  it("marks names that already exist as conflicts but still applies them", () => {
    const plan = buildRenamePlan(
      ["a.txt"],
      replaceRule({ find: "a", replace: "z" }),
      new Set(["z.txt"]),
    );

    expect(plan.rows[0]).toMatchObject({
      status: "conflict",
      message: "A file with this name already exists",
    });
    expect(plan.pairs).toEqual([{ sourceKey: "a.txt", destKey: "z.txt" }]);
  });

  it("blocks invalid names", () => {
    const rule = replaceRule({ find: "a.txt", replace: "" });

    expect(destKeys(["x/a.txt"], rule)).toEqual([["x/", "invalid"]]);
    expect(destKeys(["x/a.txt"], replaceRule({ find: "a", replace: "sub/" }))).toEqual([
      ["x/sub/.txt", "invalid"],
    ]);
    expect(destKeys(["x/ab"], replaceRule({ find: "ab", replace: ".." }))).toEqual([
      ["x/..", "invalid"],
    ]);
  });

  it("ignores folder markers and repeated keys", () => {
    const plan = buildRenamePlan(["dir/", "a.txt", "a.txt"], { kind: "case", to: "upper" });

    expect(plan.rows).toHaveLength(1);
    expect(plan.pairs).toEqual([{ sourceKey: "a.txt", destKey: "A.TXT" }]);
  });
});

describe("validateRenamePairs", () => {
  it("accepts a clean plan", () => {
    expect(validateRenamePairs([{ sourceKey: "a.txt", destKey: "b.txt" }])).toBeNull();
  });

  it.each([
    [[], "Nothing to rename"],
    [[{ sourceKey: "a.txt", destKey: "a.txt" }], "same name"],
    [[{ sourceKey: "a/", destKey: "b/" }], "Only files"],
    [[{ sourceKey: "../a", destKey: "b" }], "Invalid object key"],
    [
      [
        { sourceKey: "a", destKey: "c" },
        { sourceKey: "b", destKey: "c" },
      ],
      "Two files",
    ],
    [
      [
        { sourceKey: "a", destKey: "b" },
        { sourceKey: "b", destKey: "c" },
      ],
      "both renamed",
    ],
  ])("rejects %j", (pairs, message) => {
    expect(validateRenamePairs(pairs)).toContain(message);
  });
});

describe("diffParts", () => {
  it("isolates the changed middle of a name", () => {
    expect(diffParts("IMG_1.jpg", "photo-1.jpg")).toEqual(["", "photo-", "1.jpg"]);
    expect(diffParts("report.pdf", "report-v2.pdf")).toEqual(["report", "-v2", ".pdf"]);
    expect(diffParts("same", "same")).toEqual(["same", "", ""]);
  });
});
