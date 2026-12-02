/**
 * Generate layout documents (ADR-0005). The Generate screen is rendered from this data; the
 * default layout is just one document. Blocks bind by role (portable) or binding id.
 */
import { z } from "zod";
import { TAB_STAGES } from "../workflow/roles.ts";

export const CONTROL_STYLES = {
  number: ["slider", "scrub", "number", "chips"],
  enum: ["select", "segmented", "chips"],
  bool: ["switch", "checkbox", "segmented"],
  string: ["text", "textarea"],
} as const;
export type ControlFamily = keyof typeof CONTROL_STYLES;
export type ControlStyle = (typeof CONTROL_STYLES)[ControlFamily][number];

export const FEATURES = [
  "loaded-models",
  "prompts",
  "generate-actions",
  "resolution",
  "seed",
  "image-stage",
  /** Prompt matrix and XY plot (shared/scripts.ts). */
  "scripts",
  /** The first pass's mode: text to image, image to image or inpaint (the `source` stage). */
  "source",
] as const;
export type FeatureId = (typeof FEATURES)[number];

/** Show a block only while a value is this: one side of a switch, a picked option. A switch
 * that was never set counts as off. */
export const LayoutWhen = z.object({
  bind: z.string().regex(/^(role|id):.+/),
  is: z.union([z.boolean(), z.string(), z.number()]),
});
export type LayoutWhen = z.infer<typeof LayoutWhen>;

const common = {
  id: z.string().min(1),
  hidden: z.boolean().optional(),
  when: LayoutWhen.optional(),
  /** Columns out of 12. */
  span: z.number().int().min(1).max(12).optional(),
};

export const ParamBlock = z.object({
  type: z.literal("param"),
  bind: z.string().regex(/^(role|id):.+/),
  control: z.string().optional(),
  size: z.enum(["sm", "md", "lg"]).optional(),
  label: z.enum(["top", "inside", "hidden"]).optional(),
  title: z.string().max(40).optional(),
  /** A switch shown as buttons: the labels of its off and on sides. */
  choices: z.tuple([z.string().max(40), z.string().max(40)]).optional(),
  /**
   * A text parameter that takes the text the workflow's last run showed (its text output: the
   * score a song sang, ADR-0025): a button with this label puts it in, and sets `also` too.
   */
  fill: z.object({ label: z.string().max(40), also: LayoutWhen.optional() }).optional(),
  ...common,
});
export const FeatureBlock = z.object({
  type: z.literal("feature"),
  feature: z.enum(FEATURES),
  ...common,
});
export const StageBlock = z.object({
  type: z.literal("stage"),
  stage: z.enum(TAB_STAGES),
  ...common,
});
export const RestBlock = z.object({
  type: z.literal("params-rest"),
  title: z.string().max(40).optional(),
  ...common,
});
export const CardBlock = z.object({
  type: z.literal("card"),
  title: z.string().max(40),
  icon: z.string().optional(),
  children: z.array(z.discriminatedUnion("type", [ParamBlock, FeatureBlock])),
  ...common,
});

/** Passes shown one at a time: each card is a tab named by its title, each stage a tab with a
 * checkbox that turns it on. */
export const TabsBlock = z.object({
  type: z.literal("tabs"),
  children: z.array(z.discriminatedUnion("type", [CardBlock, StageBlock])),
  ...common,
});

export const Block = z.discriminatedUnion("type", [
  ParamBlock,
  FeatureBlock,
  StageBlock,
  RestBlock,
  CardBlock,
  TabsBlock,
]);
export type Block = z.infer<typeof Block>;
export type ParamBlock = z.infer<typeof ParamBlock>;
export type CardBlock = z.infer<typeof CardBlock>;
export type TabsBlock = z.infer<typeof TabsBlock>;

/** The blocks a group (card or tabs) holds; none for the others. */
export function blockChildren(block: Block): Block[] {
  return block.type === "card" || block.type === "tabs" ? block.children : [];
}

/** Every block, groups before what they hold. */
export function allBlocks(blocks: Block[]): Block[] {
  return blocks.flatMap((b) => [b, ...allBlocks(blockChildren(b))]);
}

export const REGIONS = ["models", "prompt", "actions", "params", "stage"] as const;
export type RegionId = (typeof REGIONS)[number];

export const LayoutDocument = z.object({
  format: z.literal("blombo.layout/1"),
  id: z.string().min(1),
  name: z.string().min(1).max(60),
  regions: z.object({
    models: z.array(Block),
    prompt: z.array(Block),
    actions: z.array(Block),
    params: z.array(Block),
    stage: z.array(Block),
  }),
});
export type LayoutDocument = z.infer<typeof LayoutDocument>;

export function controlFamily(type: string): ControlFamily | null {
  if (type === "int" || type === "float") return "number";
  if (type === "enum") return "enum";
  if (type === "bool") return "bool";
  if (type === "string") return "string";
  return null;
}

/* ── layout presets (data/profiles/<id>/layouts/<layoutId>.json) ─────────── */

/** Ids of the profile's own layouts; built-in ones (presets/layouts/) keep theirs. */
export const LayoutId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/, "Invalid layout id");
