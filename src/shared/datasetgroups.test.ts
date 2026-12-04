import { describe, expect, it } from "vitest";
import {
  arrangeDatasets,
  cleanGroups,
  type DatasetGroupsFile,
  type DatasetRow,
  forgetDataset,
  groupsFromRows,
  moveDataset,
  newGroupId,
  removeGroup,
  sortGroup,
  visibleRows,
} from "./datasetgroups.ts";
import type { TrainingDataset } from "./training.ts";

const ds = (name: string): TrainingDataset => ({
  name,
  images: 1,
  captioned: 0,
  cover: null,
  repeats: 10,
  samples: null,
});
const anime = { id: "aaaaaaaaaaaa", name: "Anime" };
const styles = { id: "bbbbbbbbbbbb", name: "Styles" };
const names = (rows: DatasetRow[]) =>
  rows.map((r) => (r.kind === "group" ? `#${r.group.name}` : r.dataset ? r.name : `?${r.name}`));

describe("dataset groups", () => {
  it("lays out ungrouped datasets, new ones after them, then each group", () => {
    const file: DatasetGroupsFile = {
      version: 1,
      ungrouped: ["zed"],
      groups: [
        { ...anime, datasets: ["Steve", "alex"] },
        { ...styles, datasets: [] },
      ],
    };
    const rows = arrangeDatasets(file, ["alex", "new", "steve", "zed"].map(ds));
    // Matched case-insensitively, shown with the folder's own name.
    expect(names(rows)).toEqual(["zed", "new", "#Anime", "steve", "alex", "#Styles"]);
  });

  it("keeps a stored name whose folder is away, unseen but in place", () => {
    const file: DatasetGroupsFile = {
      version: 1,
      ungrouped: [],
      groups: [{ ...anime, datasets: ["away", "steve"] }],
    };
    const rows = arrangeDatasets(file, [ds("steve")]);
    expect(names(rows)).toEqual(["#Anime", "?away", "steve"]);
    expect(groupsFromRows(rows).groups[0]?.datasets).toEqual(["away", "steve"]);
  });

  it("puts each dataset in the group above it", () => {
    const rows = arrangeDatasets(
      { version: 1, ungrouped: ["a", "b"], groups: [{ ...anime, datasets: ["c"] }] },
      ["a", "b", "c"].map(ds),
    );
    // Drag "a" below the Anime header.
    const [a, b, header, c] = rows as [DatasetRow, DatasetRow, DatasetRow, DatasetRow];
    expect(groupsFromRows([b, header, a, c])).toEqual({
      version: 1,
      ungrouped: ["b"],
      groups: [{ ...anime, datasets: ["a", "c"] }],
    });
  });

  it("lists each name and group once", () => {
    expect(
      cleanGroups({
        version: 1,
        ungrouped: ["a", "A"],
        groups: [
          { ...anime, datasets: ["a", "b"] },
          { ...anime, name: "Again", datasets: ["c"] },
          { ...styles, datasets: ["B", "d"] },
        ],
      }),
    ).toEqual({
      version: 1,
      ungrouped: ["a"],
      groups: [
        { ...anime, datasets: ["b"] },
        { ...styles, datasets: ["d"] },
      ],
    });
  });

  it("forgets a deleted dataset wherever it is", () => {
    const file: DatasetGroupsFile = {
      version: 1,
      ungrouped: ["a"],
      groups: [{ ...anime, datasets: ["Steve", "b"] }],
    };
    expect(forgetDataset(file, "steve").groups[0]?.datasets).toEqual(["b"]);
    expect(forgetDataset(file, "a").ungrouped).toEqual([]);
  });

  it("moves a dataset to a group's end, or out of every group", () => {
    const file: DatasetGroupsFile = {
      version: 1,
      ungrouped: ["a"],
      groups: [
        { ...anime, datasets: ["b"] },
        { ...styles, datasets: ["c"] },
      ],
    };
    const moved = moveDataset(file, "a", styles.id);
    expect(moved.ungrouped).toEqual([]);
    expect(moved.groups[1]?.datasets).toEqual(["c", "a"]);
    expect(moveDataset(moved, "c", null).ungrouped).toEqual(["c"]);
  });

  it("deletes a group, its datasets joining the ungrouped ones", () => {
    const file: DatasetGroupsFile = {
      version: 1,
      ungrouped: ["a"],
      groups: [{ ...anime, datasets: ["b", "c"] }],
    };
    expect(removeGroup(file, anime.id)).toEqual({
      version: 1,
      ungrouped: ["a", "b", "c"],
      groups: [],
    });
  });

  it("sorts one group's datasets by name, numbers first", () => {
    const file: DatasetGroupsFile = {
      version: 1,
      ungrouped: ["z", "a"],
      groups: [
        { id: "aaaaaaaaaaaa", name: "One", datasets: ["beta", "10 shots", "Alpha", "2 shots"] },
        { id: "bbbbbbbbbbbb", name: "Two", datasets: ["y", "x"] },
      ],
    };
    expect(sortGroup(file, "aaaaaaaaaaaa")).toEqual({
      version: 1,
      ungrouped: ["z", "a"],
      groups: [
        { id: "aaaaaaaaaaaa", name: "One", datasets: ["2 shots", "10 shots", "Alpha", "beta"] },
        { id: "bbbbbbbbbbbb", name: "Two", datasets: ["y", "x"] },
      ],
    });
  });

  it("searches dataset and group names, showing each hit's group", () => {
    const rows = arrangeDatasets(
      {
        version: 1,
        ungrouped: ["alex"],
        groups: [
          { ...anime, datasets: ["steve", "away"] },
          { ...styles, datasets: ["ink"] },
        ],
      },
      ["alex", "ink", "steve"].map(ds),
    );
    const hits = (q: string) => names(rows).filter((_, i) => visibleRows(rows, q)[i]);
    // An empty search hides only the name whose folder is away.
    expect(hits("")).toEqual(["alex", "#Anime", "steve", "#Styles", "ink"]);
    expect(hits("STE")).toEqual(["#Anime", "steve"]);
    expect(hits("styles")).toEqual(["#Styles", "ink"]);
    expect(hits("zzz")).toEqual([]);
  });

  it("makes 12-hex group ids", () => {
    expect(newGroupId()).toMatch(/^[0-9a-f]{12}$/);
  });
});
