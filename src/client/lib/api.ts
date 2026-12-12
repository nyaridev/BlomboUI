/**
 * Typed fetch wrapper for /api. Errors come back as ApiError with the server's message and
 * code, so the UI can show "what went wrong and what to do" instead of a status number.
 */

import type {
  ApiErrorBody,
  CheckPathResult,
  OpenProfileResponse,
  ProfileStatsResponse,
  ProfilesResponse,
  SystemInfo,
} from "@shared/api";
import type {
  CompleteMode,
  Suggestion,
  TagListInfo,
  TagListsResponse,
  TagSource,
  TagSourceInfo,
} from "@shared/autocomplete";
import type {
  BATCH_THUMB_SIZES,
  BatchCheck,
  BatchSide,
  BatchSnapshot,
  StagedFile,
  StartBatchBody,
  StartBatchResponse,
} from "@shared/batch";
import type { BridgeStatus, EditSession, ViewRunBody } from "@shared/bridge";
import {
  type BrowseFilter,
  browseQuery,
  type CivitaiAccount,
  type CivitaiBaseModels,
  type CivitaiCreator,
  type CivitaiImage,
  type CivitaiImagePage,
  type CivitaiMatch,
  type CivitaiModel,
  type CivitaiPage,
  type CivitaiSearch,
  type CivitaiView,
  type CommunityQuery,
  feedQuery,
} from "@shared/civitai";
import type {
  ComfyFileRef,
  ComfyFolderCheck,
  ComfyLogLine,
  ComfyModelList,
  ComfyStatus,
  FreeMemoryBody,
  SamplerLists,
} from "@shared/comfy";
import type { CompareTask, CompareUpdateInput, NewCompareInput } from "@shared/compare";
import type { ModelKind } from "@shared/constants";
import type { DatasetGroupsFile } from "@shared/datasetgroups";
import type { DevImageMeta, DevStorage } from "@shared/dev";
import type {
  Download,
  DownloadHistoryPage,
  DownloadPlan,
  DownloadsSnapshot,
  EnqueueBody,
} from "@shared/downloads";
import type { FileInfo } from "@shared/fileinfo";
import type {
  AddCivitaiImageBody,
  AddedImage,
  Collection,
  GalleryFacets,
  GalleryHome,
  GalleryImage,
  GalleryOverview,
  GalleryPage,
  GalleryQueryInput,
  HomeUse,
  ImageDetails,
  SyncState,
  TagCount,
  TrashEntry,
  UseKind,
} from "@shared/gallery";
import type { SharedWildcardResult } from "@shared/global";
import type {
  JobHistoryPage,
  JobHistoryQueryInput,
  JobRecordDetail,
  ModelMarks,
  PromptHistoryEntry,
  RemoveJobRecordsBody,
  RerunBody,
  SaveSnippetBody,
  Snippet,
  UsageStats,
} from "@shared/history";
import type {
  InstallBody,
  InstallState,
  NodeInstallState,
  SlotsResponse,
  TorchBuild,
} from "@shared/install";
import type { GenerateBody, GenerateResponse, Job, QueueSnapshot } from "@shared/jobs";
import type { ClearedLeftovers, LeftoverReport } from "@shared/leftovers";
import type { AppError } from "@shared/live";
import type { Catalog, CatalogStats } from "@shared/manager";
import type {
  LocalModel,
  LookupState,
  ModelDetails,
  ModelHashes,
  ModelList,
  SaveModelInfoBody,
} from "@shared/models";
import type {
  CreateProfileBody,
  PickFolderBody,
  PickImagesBody,
  Profile,
  ProfileFolder,
  UpdateProfileBody,
} from "@shared/profile";
import type { RenameChange } from "@shared/prompt/renames";
import {
  type DeletedScope,
  GLOBAL_KEY,
  type SaveScopeBody,
  type ScopeDef,
  type ScopesFile,
  type ScopesPatch,
} from "@shared/scopes";
import type { Settings, SettingsPatch } from "@shared/settings";
import type { SpeedInfo } from "@shared/speed";
import type {
  AddedDatasetImage,
  AddJobPartBody,
  CopiedLora,
  CreateJobBody,
  DatasetDetail,
  DatasetSettings,
  DuplicateCheckState,
  HuggingFaceAccount,
  ImageCrop,
  JobModelBody,
  JobSettings,
  KeepDuplicatesBody,
  PartsQueued,
  RemovedDatasetImage,
  RenumberedDataset,
  ReplaceJobPartBody,
  RevealJobBody,
  SaveSettingsPresetBody,
  SettingsPreset,
  TrainerInstallBody,
  TrainerInstallState,
  TrainerStatus,
  TrainingCurves,
  TrainingDataset,
  TrainingJob,
  TrainingLog,
  TrainingOverview,
  TrainingPartStatus,
  TrainingResults,
} from "@shared/training";
import type { EmptiedTrash, RestoredTrash, TrashItems, TrashReport } from "@shared/trash";
import type {
  WildcardEntryType,
  WildcardFile,
  WildcardInfo,
  WildcardList,
  WildcardTree,
} from "@shared/wildcards";
import type { HealthInstallBody, WorkflowHealth } from "@shared/workflow/health";
import type {
  DownloadedChoices,
  ImportResult,
  PatchValuesBody,
  PresetSummary,
  UpdateWorkflowBody,
  WorkflowDetail,
  WorkflowManifest,
  WorkflowSummary,
} from "@shared/workflow/manifest";
import type {
  StageAudio,
  StageImage,
  StageReport,
  StageVideo,
  StageVideoInfo,
} from "@shared/workflow/stages";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  raw?: BodyInit,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
  } catch {
    throw new ApiError(0, "Can't reach the BlomboUI server. Is it still running?", "offline");
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : undefined;
  if (!res.ok) {
    const err = (data ?? {}) as Partial<ApiErrorBody>;
    throw new ApiError(res.status, err.error ?? `Request failed (${res.status})`, err.code);
  }
  return data as T;
}

const pictureUrl = (id: string, key: string) =>
  `/models/picture?id=${encodeURIComponent(id)}${key === GLOBAL_KEY ? "" : `&scope=${encodeURIComponent(key)}`}`;

export const api = {
  system: () => request<SystemInfo>("GET", "/system"),
  revealProfileFolder: () => request<{ ok: true }>("POST", "/system/reveal-profile"),
  checkPath: (path: string) => request<CheckPathResult>("POST", "/system/check-path", { path }),
  checkComfyFolder: (path: string) =>
    request<ComfyFolderCheck>("POST", "/comfy/check-folder", { path }),
  pickFolder: (title: string, initial?: string) =>
    request<{ path: string | null }>("POST", "/system/pick-folder", {
      title,
      initial,
    } satisfies PickFolderBody),
  pickImages: (title: string) =>
    request<{ paths: string[] }>("POST", "/system/pick-images", { title } satisfies PickImagesBody),

  profiles: () => request<ProfilesResponse>("GET", "/profiles"),
  profileStats: () => request<ProfileStatsResponse>("GET", "/profiles/stats"),
  createProfile: (body: CreateProfileBody) => request<Profile>("POST", "/profiles", body),
  updateProfile: (id: string, body: UpdateProfileBody) =>
    request<Profile>("PATCH", `/profiles/${id}`, body),
  deleteProfile: (id: string) => request<void>("DELETE", `/profiles/${id}`),
  openProfile: (id: string) => request<OpenProfileResponse>("POST", `/profiles/${id}/open`),
  setOpenOnLaunch: (id: string | null) =>
    request<unknown>("PUT", "/profiles/open-on-launch", { id }),
  uploadAvatar: (id: string, file: Blob) =>
    request<Profile>("PUT", `/profiles/${id}/avatar`, undefined, file),
  removeAvatar: (id: string) => request<Profile>("DELETE", `/profiles/${id}/avatar`),
  importProfile: (file: Blob) => request<Profile>("POST", "/profiles/import", undefined, file),

  comfy: () => request<ComfyStatus>("GET", "/comfy"),
  comfyStart: () => request<ComfyStatus>("POST", "/comfy/start"),
  comfyStop: () => request<ComfyStatus>("POST", "/comfy/stop"),
  comfyRestart: () => request<ComfyStatus>("POST", "/comfy/restart"),
  comfyLogs: () => request<{ lines: ComfyLogLine[] }>("GET", "/comfy/logs"),
  comfyFree: (body: Partial<FreeMemoryBody>) => request<{ ok: true }>("POST", "/comfy/free", body),
  comfyRefresh: () => request<{ ok: true }>("POST", "/comfy/refresh"),
  models: (kind: ModelKind) => request<ComfyModelList>("GET", `/comfy/models/${kind}`),
  samplers: () => request<SamplerLists>("GET", "/comfy/samplers"),

  workflows: () => request<WorkflowSummary[]>("GET", "/workflows"),
  workflow: (id: string) => request<WorkflowDetail>("GET", `/workflows/${id}`),
  downloadedChoices: (id: string) =>
    request<DownloadedChoices>("GET", `/workflows/${id}/downloaded`),
  presets: () => request<PresetSummary[]>("GET", "/workflows/presets"),
  installPreset: (id: string) =>
    request<WorkflowManifest>("POST", `/workflows/presets/${id}/install`),
  importWorkflow: (file: File) =>
    request<ImportResult>(
      "POST",
      `/workflows/import?filename=${encodeURIComponent(file.name)}`,
      undefined,
      file,
    ),
  patchValues: (id: string, body: PatchValuesBody) =>
    request<WorkflowManifest>("PATCH", `/workflows/${id}/values`, body),
  updateWorkflow: (id: string, body: UpdateWorkflowBody) =>
    request<WorkflowManifest>("PATCH", `/workflows/${id}`, body),
  duplicateWorkflow: (id: string, name?: string) =>
    request<WorkflowManifest>("POST", `/workflows/${id}/duplicate`, { name }),
  deleteWorkflow: (id: string) => request<void>("DELETE", `/workflows/${id}`),
  setWorkflowThumb: (id: string, image: Blob) =>
    request<{ ok: true }>("PUT", `/workflows/${id}/thumb`, undefined, image),
  removeWorkflowThumb: (id: string) => request<{ ok: true }>("DELETE", `/workflows/${id}/thumb`),
  /** Edit in ComfyUI: a single-use token and the ComfyUI address that opens it. */
  editSession: (id: string) => request<EditSession>("POST", `/workflows/${id}/edit-session`),
  viewSession: (id: string, body: ViewRunBody) =>
    request<EditSession>("POST", `/workflows/${id}/view-session`, body),
  bridgeStatus: () => request<BridgeStatus>("GET", "/comfy/bridge"),
  installBridge: (folder: string) =>
    request<{ path: string; result: string }>("POST", "/comfy/bridge/install", { folder }),

  batch: () => request<BatchSnapshot>("GET", "/batch"),
  batchCheck: (workflowId: string) =>
    request<BatchCheck>("GET", `/batch/check/${encodeURIComponent(workflowId)}`),
  startBatch: (body: StartBatchBody) => request<StartBatchResponse>("POST", "/batch", body),
  revealBatch: (runId: string) =>
    request<{ ok: true }>("POST", `/batch/${encodeURIComponent(runId)}/reveal`),
  cancelBatch: () => request<BatchSnapshot>("POST", "/batch/cancel"),
  clearBatch: () => request<BatchSnapshot>("POST", "/batch/clear"),
  stageBatchFile: (file: File) =>
    request<StagedFile>(
      "POST",
      `/batch/files?filename=${encodeURIComponent(file.name)}`,
      undefined,
      file,
    ),

  checkStages: (workflowId: string, stages: unknown) =>
    request<StageReport>("POST", "/stages/check", { workflowId, stages }),
  uploadStageImage: (file: Blob, filename: string) =>
    request<StageImage>(
      "POST",
      `/stages/images?filename=${encodeURIComponent(filename)}`,
      undefined,
      file,
    ),
  stageImageFromGallery: (id: number) =>
    request<StageImage>("POST", "/stages/images/gallery", { id }),
  stageImageFromOutput: (ref: ComfyFileRef) =>
    request<StageImage>("POST", "/stages/images/output", ref),
  stageVideoInfo: (file: string) =>
    request<StageVideoInfo>("GET", `/stages/videos/${encodeURIComponent(file)}/info`),
  uploadStageVideo: (file: Blob, filename: string) =>
    request<StageVideo>(
      "POST",
      `/stages/videos?filename=${encodeURIComponent(filename)}`,
      undefined,
      file,
    ),
  stageVideoFromGallery: (id: number) =>
    request<StageVideo>("POST", "/stages/videos/gallery", { id }),
  stageVideoFromOutput: (ref: ComfyFileRef) =>
    request<StageVideo>("POST", "/stages/videos/output", ref),
  uploadStageAudio: (file: Blob, filename: string) =>
    request<StageAudio>(
      "POST",
      `/stages/audio?filename=${encodeURIComponent(filename)}`,
      undefined,
      file,
    ),
  stageAudioFromGallery: (id: number) =>
    request<StageAudio>("POST", "/stages/audio/gallery", { id }),
  stageAudioFromOutput: (ref: ComfyFileRef) =>
    request<StageAudio>("POST", "/stages/audio/output", ref),
  previewMap: (file: string, preprocessor: string, resolution: number) =>
    request<ComfyFileRef>("POST", "/stages/preview", { file, preprocessor, resolution }),

  suggest: (q: string, mode: CompleteMode, limit: number, signal?: AbortSignal) =>
    fetch(`/api/autocomplete?${query({ q, mode, limit })}`, { signal }).then((r) =>
      r.ok ? (r.json() as Promise<Suggestion[]>) : ([] as Suggestion[]),
    ),
  tagLists: () => request<TagListsResponse>("GET", "/autocomplete/lists"),
  addTagList: (file: File) =>
    request<TagListInfo>(
      "POST",
      `/autocomplete/lists?filename=${encodeURIComponent(file.name)}`,
      undefined,
      file,
    ),
  tagSources: () => request<TagSourceInfo[]>("GET", "/autocomplete/lists/sources"),
  downloadTagList: (source: TagSource["id"]) =>
    request<TagListInfo>("POST", "/autocomplete/lists/download", { source }),
  removeTagList: (file: string) =>
    request<void>("DELETE", `/autocomplete/lists/${encodeURIComponent(file)}`),
  revealTagLists: () => request<{ ok: true }>("POST", "/autocomplete/lists/reveal"),
  clearFrequentTags: () => request<void>("DELETE", "/autocomplete/frequent"),

  queue: () => request<QueueSnapshot>("GET", "/jobs"),
  generate: (body: GenerateBody) => request<GenerateResponse>("POST", "/jobs", body),
  interrupt: () => request<QueueSnapshot>("POST", "/jobs/interrupt"),
  cancelAll: () => request<QueueSnapshot>("POST", "/jobs/cancel"),
  cancelJob: (id: string) => request<QueueSnapshot>("DELETE", `/jobs/${id}`),
  reorderQueue: (ids: string[]) => request<QueueSnapshot>("PUT", "/jobs/order", { ids }),
  cancelGroup: (id: string) =>
    request<QueueSnapshot>("POST", `/jobs/groups/${encodeURIComponent(id)}/cancel`),

  wildcards: () => request<WildcardList>("GET", "/wildcards"),
  wildcardTree: () => request<WildcardTree>("GET", "/wildcards/tree"),
  /** Share the file that defines a wildcard with every profile (ADR-0026). */
  shareWildcard: (name: string) =>
    request<SharedWildcardResult>("POST", "/wildcards/share", { name }),
  unshareWildcard: (name: string) =>
    request<SharedWildcardResult>("POST", "/wildcards/unshare", { name }),
  wildcardInfo: (name: string) =>
    request<WildcardInfo>("GET", `/wildcards/info?name=${encodeURIComponent(name)}`),
  wildcardFile: (path: string) =>
    request<WildcardFile>("GET", `/wildcards/file?path=${encodeURIComponent(path)}`),
  saveWildcard: (
    path: string,
    text: string,
    baseMtime: number | null,
    renames: RenameChange[] = [],
  ) => request<WildcardFile>("PUT", "/wildcards/file", { path, text, baseMtime, renames }),
  setWildcardPicture: (name: string, image: Blob) =>
    request<{ ok: true }>(
      "PUT",
      `/wildcards/picture?name=${encodeURIComponent(name)}`,
      undefined,
      image,
    ),
  removeWildcardPicture: (name: string) =>
    request<{ ok: true }>("DELETE", `/wildcards/picture?name=${encodeURIComponent(name)}`),
  leftovers: () => request<LeftoverReport>("GET", "/leftovers"),
  clearLeftovers: (ids: string[]) => request<ClearedLeftovers>("POST", "/leftovers/clear", { ids }),
  /** Settings → Trash: what the profile's trash holds, by section. */
  profileTrash: () => request<TrashReport>("GET", "/trash"),
  /** An open section's items, with their pictures. */
  trashItems: (section: string) =>
    request<TrashItems>("GET", `/trash/items?section=${encodeURIComponent(section)}`),
  /** Puts one item back where it was; answers with the name it has now. */
  restoreTrashItem: (section: string, item: string) =>
    request<RestoredTrash>("POST", "/trash/restore", { section, item }),
  /** Opens the trash folder (or one section's) in the file manager. */
  openProfileTrash: (section?: string) => request<{ ok: true }>("POST", "/trash/open", { section }),
  /** Deletes a section's files for good, or everything in the trash. */
  emptyProfileTrash: (section?: string) =>
    request<EmptiedTrash>("POST", "/trash/empty", { section }),
  createWildcard: (path: string, type: WildcardEntryType) =>
    request<{ ok: true }>("POST", "/wildcards/create", { path, type }),
  moveWildcard: (from: string, to: string) =>
    request<{ ok: true }>("POST", "/wildcards/move", { from, to }),
  trashWildcard: (path: string) => request<{ ok: true }>("POST", "/wildcards/trash", { path }),
  revealWildcard: (path: string) => request<{ ok: true }>("POST", "/wildcards/reveal", { path }),
  openWildcardFolder: (folder: string) =>
    request<{ ok: true }>("POST", "/wildcards/open-folder", { folder }),
  renameWildcard: (name: string, to: string, folder: boolean) =>
    request<RenameChange>("POST", "/wildcards/rename", { name, to, folder }),
  renameRefs: (changes: RenameChange[]) =>
    request<{ files: number }>("POST", "/wildcards/rename-refs", { changes }),

  settings: () => request<Settings>("GET", "/settings"),
  updateSettings: (patch: SettingsPatch) => request<Settings>("PATCH", "/settings", patch),

  galleryOverview: () => request<GalleryOverview>("GET", "/gallery/overview"),
  galleryHome: (seed: number) => request<GalleryHome>("GET", `/gallery/home?seed=${seed}`),
  galleryUses: (kind: UseKind, seed: number) =>
    request<HomeUse[]>("GET", `/gallery/uses?kind=${kind}&seed=${seed}`),
  galleryImages: (q: GalleryQueryInput) =>
    request<GalleryPage>("GET", `/gallery/images?${query(q)}`),
  /** Dev mode only (the Saved data view): the profile's folder and tables, one image's metadata. */
  devStorage: () => request<DevStorage>("GET", "/dev/storage"),
  devImage: (id: number) => request<DevImageMeta>("GET", `/dev/images/${id}`),
  galleryFacets: (library: string) =>
    request<GalleryFacets>("GET", `/gallery/facets?library=${encodeURIComponent(library)}`),
  galleryImage: (id: number) => request<ImageDetails>("GET", `/gallery/images/${id}`),
  favorite: (ids: number[], favorite: boolean) =>
    request<{ ok: true }>("POST", "/gallery/favorite", { ids, favorite }),
  trashImages: (ids: number[]) =>
    request<{ moved: number; ids: string[] }>("POST", "/gallery/trash", { ids }),
  galleryTrash: () => request<TrashEntry[]>("GET", "/gallery/trash"),
  restoreImages: (ids: string[]) =>
    request<{ restored: number }>("POST", "/gallery/trash/restore", { ids }),
  emptyTrash: (ids?: string[]) =>
    request<{ deleted: number }>("POST", "/gallery/trash/empty", { ids }),
  gallerySync: () => request<SyncState>("POST", "/gallery/sync"),
  revealImage: (id: number) => request<{ ok: true }>("POST", `/gallery/images/${id}/reveal`),
  addLibrary: (name: string, path: string) =>
    request<ProfileFolder>("POST", "/gallery/libraries", { name, path }),
  renameLibrary: (id: string, name: string) =>
    request<{ ok: true }>("PATCH", `/gallery/libraries/${encodeURIComponent(id)}`, { name }),
  removeLibrary: (id: string) =>
    request<void>("DELETE", `/gallery/libraries/${encodeURIComponent(id)}`),
  outputImages: (refs: ComfyFileRef[]) =>
    request<Array<GalleryImage | null>>("POST", "/gallery/outputs", { refs }),
  rateImages: (ids: number[], rating: number) =>
    request<{ ok: true }>("POST", "/gallery/rating", { ids, rating }),
  tagImages: (ids: number[], add: string[], remove: string[]) =>
    request<{ ok: true }>("POST", "/gallery/tags", { ids, add, remove }),
  galleryTags: () => request<TagCount[]>("GET", "/gallery/tags"),
  collections: () => request<Collection[]>("GET", "/gallery/collections"),
  createCollection: (name: string) => request<Collection>("POST", "/gallery/collections", { name }),
  renameCollection: (id: string, name: string) =>
    request<{ ok: true }>("PATCH", `/gallery/collections/${encodeURIComponent(id)}`, { name }),
  removeCollection: (id: string) =>
    request<void>("DELETE", `/gallery/collections/${encodeURIComponent(id)}`),
  collectImages: (id: string, ids: number[], remove = false) =>
    request<{ changed: number }>("POST", `/gallery/collections/${encodeURIComponent(id)}/items`, {
      ids,
      remove,
    }),

  jobHistory: (q: JobHistoryQueryInput) =>
    request<JobHistoryPage>("GET", `/history/jobs?${query(q)}`),
  jobRecord: (id: string) => request<JobRecordDetail>("GET", `/history/jobs/${id}`),
  rerunJob: (id: string, newSeed = false) =>
    request<{ job: Job }>("POST", `/history/jobs/${id}/rerun`, { newSeed } satisfies RerunBody),
  removeJobRecords: (body: RemoveJobRecordsBody) =>
    request<{ removed: number }>("POST", "/history/jobs/remove", body),
  promptHistory: (q: string, limit = 50) =>
    request<PromptHistoryEntry[]>("GET", `/history/prompts?${query({ q, limit })}`),
  usageStats: () => request<UsageStats>("GET", "/history/stats"),
  errorLog: () => request<AppError[]>("GET", "/history/errors"),
  clearErrorLog: (ids?: string[]) =>
    request<{ removed: number }>("POST", "/history/errors/clear", { ids }),
  compareTasks: () => request<CompareTask[]>("GET", "/compare"),
  newCompare: (body: NewCompareInput) => request<CompareTask>("POST", "/compare", body),
  updateCompare: (id: string, body: CompareUpdateInput) =>
    request<CompareTask>("PATCH", `/compare/${encodeURIComponent(id)}`, body),
  removeCompare: (id: string) => request<void>("DELETE", `/compare/${encodeURIComponent(id)}`),
  cloneCompare: (id: string) =>
    request<CompareTask>("POST", `/compare/${encodeURIComponent(id)}/clone`),
  startCompare: (id: string, mode: "missing" | "all") =>
    request<CompareTask>("POST", `/compare/${encodeURIComponent(id)}/start`, { mode }),
  stopCompare: (id: string) => request<void>("POST", `/compare/${encodeURIComponent(id)}/stop`),
  snippets: () => request<Snippet[]>("GET", "/history/snippets"),
  saveSnippet: (body: SaveSnippetBody) => request<Snippet>("POST", "/history/snippets", body),
  removeSnippet: (id: string) =>
    request<void>("DELETE", `/history/snippets/${encodeURIComponent(id)}`),
  modelMarks: () => request<ModelMarks>("GET", "/history/model-marks"),
  setModelFavorite: (kind: ModelKind | "wildcards", name: string, favorite: boolean) =>
    request<ModelMarks>("POST", "/history/model-marks", { kind, name, favorite }),

  localModels: (rescan = false) =>
    request<ModelList>("GET", `/models/local${rescan ? "?rescan=1" : ""}`),
  modelDetails: (id: string) =>
    request<ModelDetails>("GET", `/models/local/details?id=${encodeURIComponent(id)}`),
  renameModel: (id: string, name: string) =>
    request<LocalModel>("POST", "/models/rename", { id, name }),
  moveModel: (id: string, folder: string) =>
    request<LocalModel>("POST", "/models/move", { id, folder }),
  revealModel: (id: string) => request<{ ok: true }>("POST", "/models/reveal", { id }),
  openModelFolder: (kind: ModelKind, folder: string, root?: string) =>
    request<{ ok: true }>("POST", "/models/open-folder", { kind, folder, root }),
  renameModelFolder: (kind: ModelKind, folder: string, name: string, root?: string) =>
    request<{ ok: true }>("POST", "/models/rename-folder", { kind, folder, name, root }),
  /** Share one of this profile's models with every profile, or stop sharing one (ADR-0026). */
  shareModel: (id: string) => request<{ ok: true }>("POST", "/global/models/share", { id }),
  unshareModel: (id: string) => request<{ ok: true }>("POST", "/global/models/unshare", { id }),
  /** Into the profile's trash: a model with its sidecars, or a folder below a kind folder. */
  removeModel: (id: string) => request<{ ok: true }>("POST", "/models/remove", { id }),
  removeModelFolder: (kind: ModelKind, folder: string, root?: string) =>
    request<{ ok: true }>("POST", "/models/remove-folder", { kind, folder, root }),
  saveModelInfo: (body: SaveModelInfoBody) => request<ModelDetails>("PATCH", "/models/info", body),
  /** `key`: "global" or the scope ids the picture is for (shared/scopes.ts → pictureKey). */
  setModelPicture: (id: string, image: Blob, key: string) =>
    request<{ ok: true }>("PUT", pictureUrl(id, key), undefined, image),
  removeModelPicture: (id: string, key: string) =>
    request<{ ok: true }>("DELETE", pictureUrl(id, key)),

  scopes: () => request<ScopesFile>("GET", "/scopes"),
  patchScopes: (body: ScopesPatch) => request<ScopesFile>("PATCH", "/scopes", body),
  createScope: (body: SaveScopeBody) => request<ScopeDef>("POST", "/scopes", body),
  saveScope: (id: string, body: SaveScopeBody) =>
    request<ScopeDef>("PUT", `/scopes/${encodeURIComponent(id)}`, body),
  deleteScope: (id: string) => request<DeletedScope>("DELETE", `/scopes/${encodeURIComponent(id)}`),
  modelHashes: (id: string) =>
    request<ModelHashes>("GET", `/models/hash?id=${encodeURIComponent(id)}`),

  fileInfo: (file: Blob, filename: string) =>
    request<FileInfo>(
      "POST",
      `/fileinfo?filename=${encodeURIComponent(filename)}`,
      undefined,
      file,
    ),
  /** Add an image from your PC to the gallery (copied into the outputs folder's imported/). */
  addImageFile: (file: Blob, filename: string) =>
    request<AddedImage>(
      "POST",
      `/gallery/import?filename=${encodeURIComponent(filename)}`,
      undefined,
      file,
    ),
  /** Add a Civitai image to the gallery (its original file, into the outputs folder's civitai/). */
  addCivitaiImage: (body: AddCivitaiImageBody) =>
    request<AddedImage>("POST", "/gallery/import/civitai", body),
  /** A dropped model's SHA256: the file streams to the server, which keeps nothing. */
  fileHash: (file: Blob) => request<ModelHashes>("POST", "/fileinfo/hash", undefined, file),
  galleryFileInfo: (id: number) => request<FileInfo>("GET", `/fileinfo/gallery/${id}`),
  modelFileInfo: (id: string) =>
    request<FileInfo>("GET", `/fileinfo/model?id=${encodeURIComponent(id)}`),

  modelLookup: () => request<LookupState>("GET", "/models/lookup"),
  startModelLookup: () => request<LookupState>("POST", "/models/lookup"),

  civitaiAccount: () => request<CivitaiAccount>("GET", "/civitai/account"),
  setCivitaiKey: (key: string, check = true) =>
    request<CivitaiAccount>("PUT", "/civitai/account/key", { key, check }),
  removeCivitaiKey: () => request<CivitaiAccount>("DELETE", "/civitai/account/key"),
  /** Open a page of the profile's Civitai site in the system browser (desktop window). */
  openCivitaiPage: (url: string) => request<{ ok: true }>("POST", "/civitai/open-page", { url }),
  civitaiModels: (filter: BrowseFilter, cursor: string | null) =>
    request<CivitaiPage>("GET", `/civitai/models?${browseQuery(filter, cursor)}`),
  civitaiFeed: (users: string[], filter: BrowseFilter) =>
    request<CivitaiPage>("GET", `/civitai/feed?${feedQuery(users, filter)}`),
  /** Who a username is on Civitai; a followed creator's saved name and picture follow the answer. */
  lookupCivitaiCreator: (username: string) =>
    request<CivitaiCreator | null>(
      "POST",
      `/civitai/creators/${encodeURIComponent(username)}/lookup`,
    ),
  civitaiModel: (id: number) => request<CivitaiModel>("GET", `/civitai/models/${id}`),
  civitaiVersionImages: (id: number) =>
    request<CivitaiImage[]>("GET", `/civitai/versions/${id}/images`),
  civitaiCommunityImages: (id: number, query: CommunityQuery) => {
    const q = new URLSearchParams({ sort: query.sort, period: query.period });
    if (query.cursor) q.set("cursor", query.cursor);
    return request<CivitaiImagePage>("GET", `/civitai/versions/${id}/community?${q}`);
  },
  civitaiByHash: (sha256: string) =>
    request<CivitaiMatch>("GET", `/civitai/by-hash/${encodeURIComponent(sha256)}`),
  civitaiViews: () => request<CivitaiView[]>("GET", "/civitai/history/views"),
  clearCivitaiViews: () => request<{ ok: true }>("DELETE", "/civitai/history/views"),
  forgetCivitaiView: (modelId: number) =>
    request<{ ok: true }>("DELETE", `/civitai/history/views/${modelId}`),
  civitaiSearches: () => request<CivitaiSearch[]>("GET", "/civitai/history/searches"),
  civitaiBaseModels: () => request<CivitaiBaseModels>("GET", "/civitai/base-models"),
  forgetCivitaiSearch: (q?: string) =>
    request<{ ok: true }>(
      "DELETE",
      `/civitai/history/searches${q === undefined ? "" : `?q=${encodeURIComponent(q)}`}`,
    ),

  downloads: () => request<DownloadsSnapshot>("GET", "/downloads"),
  planDownload: (body: EnqueueBody) => request<DownloadPlan>("POST", "/downloads/plan", body),
  download: (body: EnqueueBody) => request<Download>("POST", "/downloads", body),
  pauseDownload: (id: string) => request<Download>("POST", `/downloads/${id}/pause`),
  resumeDownload: (id: string) => request<Download>("POST", `/downloads/${id}/resume`),
  cancelDownload: (id: string) => request<Download>("POST", `/downloads/${id}/cancel`),
  clearDownloads: () => request<DownloadsSnapshot>("POST", "/downloads/clear"),
  revealDownload: (id: string) => request<{ ok: true }>("POST", `/downloads/${id}/reveal`),
  downloadHistory: (offset: number, limit: number) =>
    request<DownloadHistoryPage>("GET", `/downloads/history?offset=${offset}&limit=${limit}`),
  clearDownloadHistory: () => request<{ ok: true }>("DELETE", "/downloads/history"),
  removeDownloadRecord: (id: string) =>
    request<{ ok: true }>("DELETE", `/downloads/history/${encodeURIComponent(id)}`),

  catalog: (refresh = false) =>
    request<Catalog>("GET", `/manager/catalog${refresh ? "?refresh=1" : ""}`),
  catalogDownloads: () => request<CatalogStats>("GET", "/manager/downloads"),

  comfySlots: () => request<SlotsResponse>("GET", "/comfy/slots"),
  installComfy: (body: InstallBody) => request<InstallState>("POST", "/comfy/install", body),
  cancelInstall: () => request<InstallState>("POST", "/comfy/install/cancel"),
  nodeInstall: () => request<NodeInstallState>("GET", "/comfy/nodes"),
  /** Reinstalls the open profile's slot's PyTorch for another CUDA build (a node install run). */
  switchTorch: (build: TorchBuild) => request<NodeInstallState>("POST", "/comfy/torch", { build }),
  comfySpeed: () => request<SpeedInfo>("GET", "/comfy/speed"),

  /** LoRA training's trainer, OneTrainer (ADR-0024). */
  trainer: () => request<TrainerStatus>("GET", "/training/trainer"),
  installTrainer: (body: TrainerInstallBody) =>
    request<TrainerInstallState>("POST", "/training/trainer/install", body),
  cancelTrainerInstall: () =>
    request<TrainerInstallState>("POST", "/training/trainer/install/cancel"),
  revealTrainer: () => request<{ ok: true }>("POST", "/training/trainer/reveal"),
  /** The profile's Hugging Face key: write-only, the answer says only whether one is set. */
  huggingFaceAccount: () => request<HuggingFaceAccount>("GET", "/training/huggingface"),
  setHuggingFaceKey: (key: string, check = true) =>
    request<HuggingFaceAccount>("PUT", "/training/huggingface/key", { key, check }),
  removeHuggingFaceKey: () => request<HuggingFaceAccount>("DELETE", "/training/huggingface/key"),
  trainingOverview: () => request<TrainingOverview>("GET", "/training/overview"),
  /** Get base model: what a preset needs and how much of it is here. */
  trainingParts: (preset: string) =>
    request<TrainingPartStatus[]>("GET", `/training/presets/${encodeURIComponent(preset)}/parts`),
  downloadTrainingPart: (preset: string, index: number) =>
    request<PartsQueued>(
      "POST",
      `/training/presets/${encodeURIComponent(preset)}/parts/${index}/download`,
    ),
  /** Add the suggested training folder to the open profile. */
  addTrainingFolder: () => request<{ ok: true }>("POST", "/training/folder"),
  createTrainingJob: (body: CreateJobBody) => request<TrainingJob>("POST", "/training/jobs", body),
  startTrainingJob: (name: string) =>
    request<TrainingJob>("POST", `/training/jobs/${encodeURIComponent(name)}/start`),
  /** Moves the job's earlier runs (LoRAs, samples, curves, log) to the trash, then starts it. */
  restartTrainingJob: (name: string) =>
    request<TrainingJob>("POST", `/training/jobs/${encodeURIComponent(name)}/restart`),
  /** `save`: a checkpoint first, then it stops (Continue picks up there). */
  stopTrainingJob: (name: string, save: boolean) =>
    request<{ ok: true }>("POST", `/training/jobs/${encodeURIComponent(name)}/stop`, { save }),
  trainingJobAction: (name: string, action: "save" | "sample") =>
    request<{ ok: true }>("POST", `/training/jobs/${encodeURIComponent(name)}/${action}`),
  revealTrainingJob: (name: string, folder: RevealJobBody["folder"]) =>
    request<{ ok: true }>("POST", `/training/jobs/${encodeURIComponent(name)}/reveal`, { folder }),
  /** Moves the job's folder to the profile's trash. */
  deleteTrainingJob: (name: string) =>
    request<{ ok: true }>("DELETE", `/training/jobs/${encodeURIComponent(name)}`),
  trainingResults: (name: string) =>
    request<TrainingResults>("GET", `/training/jobs/${encodeURIComponent(name)}/results`),
  trainingCurves: (name: string) =>
    request<TrainingCurves>("GET", `/training/jobs/${encodeURIComponent(name)}/curves`),
  trainingLog: (name: string) =>
    request<TrainingLog>("GET", `/training/jobs/${encodeURIComponent(name)}/log`),
  /** Saves one of the job's LoRAs into the models folder's loras/trained/<job>/. */
  copyTrainingLora: (name: string, file: string) =>
    request<CopiedLora>("POST", `/training/jobs/${encodeURIComponent(name)}/loras`, { file }),
  /** The dataset library in the training folders' _datasets/. */
  trainingDatasets: () => request<TrainingDataset[]>("GET", "/training/datasets"),
  /** The dataset list's groups and order (the profile's dataset-groups.json). */
  datasetGroups: () => request<DatasetGroupsFile>("GET", "/training/dataset-groups"),
  saveDatasetGroups: (file: DatasetGroupsFile) =>
    request<DatasetGroupsFile>("PUT", "/training/dataset-groups", file),
  trainingDataset: (name: string) =>
    request<DatasetDetail>("GET", `/training/datasets/${encodeURIComponent(name)}`),
  createTrainingDataset: (name: string) =>
    request<DatasetDetail>("POST", "/training/datasets", { name }),
  /** Jobs still to copy it in follow the new name. */
  renameTrainingDataset: (name: string, to: string) =>
    request<{ name: string }>("POST", `/training/datasets/${encodeURIComponent(name)}/rename`, {
      name: to,
    }),
  /** An image's crop for training; null drops it. The file stays as it is. */
  setDatasetCrop: (name: string, file: string, crop: ImageCrop | null) =>
    request<{ ok: true }>("PUT", `/training/datasets/${encodeURIComponent(name)}/crops`, {
      file,
      crop,
    }),
  /** Moves the dataset to the profile's trash. */
  deleteTrainingDataset: (name: string) =>
    request<{ ok: true }>("DELETE", `/training/datasets/${encodeURIComponent(name)}`),
  /** Its training settings, saved in its folder. */
  /** The job's training settings (refused while it runs, once it's done, and for a trained LoRA's shape). */
  setJobSettings: (job: string, settings: JobSettings) =>
    request<TrainingJob>("PUT", `/training/jobs/${encodeURIComponent(job)}/settings`, settings),
  setJobModel: (job: string, body: JobModelBody) =>
    request<TrainingJob>("PUT", `/training/jobs/${encodeURIComponent(job)}/model`, body),
  setJobTrigger: (job: string, triggerWord: string) =>
    request<TrainingJob>("PUT", `/training/jobs/${encodeURIComponent(job)}/trigger`, {
      triggerWord,
    }),
  /** Training settings saved by name (the profile's training-presets.json). */
  settingsPresets: () => request<SettingsPreset[]>("GET", "/training/settings-presets"),
  saveSettingsPreset: (body: SaveSettingsPresetBody) =>
    request<SettingsPreset>("POST", "/training/settings-presets", body),
  deleteSettingsPreset: (id: string) =>
    request<{ ok: true }>("DELETE", `/training/settings-presets/${encodeURIComponent(id)}`),
  /** `file`: an exported preset's parsed JSON; the server checks it. */
  importSettingsPreset: (file: unknown) =>
    request<SettingsPreset>("POST", "/training/settings-presets/import", { file }),
  /** Adds a library dataset to the job, copied in on its next start. */
  addJobPart: (job: string, body: AddJobPartBody) =>
    request<TrainingJob>("POST", `/training/jobs/${encodeURIComponent(job)}/parts`, body),
  /** Takes a part out of the job; its copy of the dataset moves to the profile's trash. */
  removeJobPart: (job: string, folder: string) =>
    request<TrainingJob>(
      "DELETE",
      `/training/jobs/${encodeURIComponent(job)}/parts/${encodeURIComponent(folder)}`,
    ),
  /** Puts a library dataset in a part's place; the part goes as removeJobPart takes it. */
  replaceJobPart: (job: string, folder: string, body: ReplaceJobPartBody) =>
    request<TrainingJob>(
      "PUT",
      `/training/jobs/${encodeURIComponent(job)}/parts/${encodeURIComponent(folder)}`,
      body,
    ),
  /** A job part's own settings (new repeats rename its folder). */
  setJobPartSettings: (job: string, folder: string, settings: DatasetSettings) =>
    request<TrainingJob>(
      "PUT",
      `/training/jobs/${encodeURIComponent(job)}/parts/${encodeURIComponent(folder)}/settings`,
      settings,
    ),
  saveDatasetSettings: (name: string, settings: DatasetSettings) =>
    request<DatasetSettings>(
      "PUT",
      `/training/datasets/${encodeURIComponent(name)}/settings`,
      settings,
    ),
  datasetDuplicates: (name: string) =>
    request<DuplicateCheckState>(
      "GET",
      `/training/datasets/${encodeURIComponent(name)}/duplicates`,
    ),
  checkDatasetDuplicates: (name: string) =>
    request<DuplicateCheckState>(
      "POST",
      `/training/datasets/${encodeURIComponent(name)}/duplicates`,
    ),
  stopDatasetDuplicates: (name: string) =>
    request<DuplicateCheckState>(
      "DELETE",
      `/training/datasets/${encodeURIComponent(name)}/duplicates`,
    ),
  /** Keep a duplicate group's pictures together, or stop (its Undo). */
  keepDatasetDuplicates: (name: string, body: KeepDuplicatesBody) =>
    request<DuplicateCheckState>(
      "POST",
      `/training/datasets/${encodeURIComponent(name)}/duplicates/kept`,
      body,
    ),
  /** Auto rename: its images become 1.png, 2.png… (JPEG and WebP converted to PNG). */
  renumberDataset: (name: string) =>
    request<RenumberedDataset>("POST", `/training/datasets/${encodeURIComponent(name)}/renumber`),
  revealTrainingDataset: (name: string) =>
    request<{ ok: true }>("POST", `/training/datasets/${encodeURIComponent(name)}/reveal`),
  /** Adds an image; answers with the name it got ("a (2).png" when "a.png"'s was taken). */
  addDatasetImage: (name: string, file: File) =>
    request<AddedDatasetImage>(
      "POST",
      `/training/datasets/${encodeURIComponent(name)}/images?file=${encodeURIComponent(file.name)}`,
      undefined,
      file,
    ),
  setDatasetCaption: (name: string, file: string, text: string) =>
    request<{ ok: true }>("PUT", `/training/datasets/${encodeURIComponent(name)}/captions`, {
      file,
      text,
    }),
  /** Moves an image and its caption to the profile's trash. */
  /** Move an image to the dataset's Removed view; the id puts it back. */
  deleteDatasetImage: (name: string, file: string) =>
    request<{ id: string }>(
      "DELETE",
      `/training/datasets/${encodeURIComponent(name)}/images/${encodeURIComponent(file)}`,
    ),
  datasetRemoved: (name: string) =>
    request<RemovedDatasetImage[]>("GET", `/training/datasets/${encodeURIComponent(name)}/removed`),
  restoreDatasetImage: (name: string, id: string) =>
    request<{ file: string }>(
      "POST",
      `/training/datasets/${encodeURIComponent(name)}/removed/${encodeURIComponent(id)}/restore`,
    ),
  /** Delete removed images for good: one, or all of the dataset's. */
  clearDatasetRemoved: (name: string, id?: string) =>
    request<{ deleted: number }>(
      "DELETE",
      `/training/datasets/${encodeURIComponent(name)}/removed${id ? `/${encodeURIComponent(id)}` : ""}`,
    ),
  /** What a workflow needs that ComfyUI doesn't have, and its fixes (ADR-0018). */
  workflowHealth: (id: string, values: Record<string, unknown>) =>
    request<WorkflowHealth>("POST", `/workflows/${id}/health`, { values }),
  healthInstall: (id: string, body: HealthInstallBody) =>
    request<{ ok: true }>("POST", `/workflows/${id}/health/install`, body),
  healthDownload: (id: string, file: string) =>
    request<{ ok: true }>("POST", `/workflows/${id}/health/download`, { file }),
  healthRebuild: (id: string) =>
    request<WorkflowManifest>("POST", `/workflows/${id}/health/rebuild`),
  /** Install stage custom node packs (by repository URL) into the managed slot. */
  installNodes: (packs: string[]) =>
    request<NodeInstallState>("POST", "/comfy/nodes/install", { packs }),
  cancelNodeInstall: () => request<NodeInstallState>("POST", "/comfy/nodes/cancel"),
};

/** Query string from defined values only. */
function query(params: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  return q.toString();
}

/** The zip download of a whole profile (Settings → About). */
export function profileExportUrl(id: string): string {
  return `/api/profiles/${encodeURIComponent(id)}/export`;
}

/** A training settings preset as a .json download. */
export function settingsPresetExportUrl(id: string): string {
  return `/api/training/settings-presets/${encodeURIComponent(id)}/export`;
}

/** The .blombo download of a workflow. */
export function workflowExportUrl(id: string): string {
  return `/api/workflows/${encodeURIComponent(id)}/export`;
}

/** A batch item's input or result picture; `size` asks for a thumbnail that wide. */
export function batchItemUrl(
  runId: string,
  index: number,
  side: BatchSide,
  size?: (typeof BATCH_THUMB_SIZES)[number],
): string {
  const base = `/api/batch/${encodeURIComponent(runId)}/items/${index}/${side}`;
  return size ? `${base}?size=${size}` : base;
}

/** A stage's control image (named by its content, so it's cached for good). */
export function stageImageUrl(file: string): string {
  return `/api/stages/images/${encodeURIComponent(file)}`;
}

/** Avatar URL versioned by when the picture changed, so a new upload shows at once. */
export function avatarUrl(profile: Pick<Profile, "id" | "hasAvatar" | "avatarAt">): string | null {
  return profile.hasAvatar
    ? `/api/profiles/${profile.id}/avatar?v=${encodeURIComponent(profile.avatarAt ?? "")}`
    : null;
}
