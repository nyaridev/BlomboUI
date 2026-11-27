/** Design-system barrel. Features import controls from "@client/ui" only. */
export { Art, artStyle } from "./Art";
export { Avatar } from "./Avatar";
export { Button, type ButtonProps, IconButton, type IconButtonProps } from "./Button";
export { Carousel, type CarouselImage } from "./Carousel";
export { CommandPalette, type PaletteItem } from "./CommandPalette";
export { CropBox } from "./CropBox";
export { type DayRange, quickRanges, today } from "./calendar";
export {
  type Bounds,
  fitRatio,
  fullRect,
  MIN_CROP,
  type Rect,
  turnRect,
} from "./cropGeometry";
export { Dialog } from "./Dialog";
export {
  Badge,
  CountBubble,
  Kbd,
  Meter,
  ProgressRing,
  RunBar,
  Skeleton,
  Spinner,
  StatusDot,
  type Tone,
} from "./feedback";
export {
  ContextMenuHost,
  Menu,
  type MenuEntry,
  openContextMenu,
  Popover,
  Tooltip,
} from "./floating";
export { type CompareMode, type CompareSide, ImageCompare } from "./ImageCompare";
export { ImageCompareDialog } from "./ImageCompareDialog";
export { ImageFramer, ZOOM_MAX } from "./ImageFramer";
export { ImageStrip } from "./ImageStrip";
export { ImageViewer, type ViewerImage } from "./ImageViewer";
export { Field, TextArea, TextField } from "./inputs";
export { LineChart } from "./LineChart";
export {
  CopyButton,
  DropZone,
  EmptyState,
  FloatingBar,
  InlineInput,
  ProgressBar,
  type Property,
  PropertyList,
  type Stat,
  StatStrip,
  TreeRow,
  Veil,
} from "./library";
export { MaskPainter, type MaskPainterHandle } from "./MaskPainter";
export { type CardKind, type CardMark, FallbackFace, KIND_STYLE, ModelCard } from "./ModelCard";
export { NumberField } from "./NumberField";
export { PickerField } from "./PickerField";
export { RangeCalendar } from "./RangeCalendar";
export { type ResizeAxis, ResizeGrip } from "./ResizeGrip";
export { MultiSelect, Select, type SelectOption } from "./Select";
export { SharpImage, useSharp } from "./SharpImage";
export { Sheet } from "./Sheet";
export {
  type NumberControlProps,
  ScrubField,
  Slider,
  type SliderLook,
  SliderLookContext,
} from "./Slider";
export { Splitter } from "./Splitter";
export { StarRating } from "./StarRating";
export { Notice, type UnitTab, UnitTabs } from "./stage";
export { Collapsible, Divider, InheritRow, Panel, SectionTitle } from "./surfaces";
export { type TabItem, Tabs } from "./Tabs";
export { Tour, type TourStep } from "./Tour";
export { Toaster, toast } from "./toast";
export {
  Checkbox,
  Chip,
  MultiSegmented,
  Segmented,
  type SegmentOption,
  Switch,
} from "./toggles";
export { FIT, useZoomPan, type ZoomView } from "./zoomPan";
