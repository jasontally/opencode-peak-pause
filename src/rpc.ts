import { Rpc } from "@opencode/plugin/rpc"
import { Option, Schema } from "effect"
import { PLUGIN_ID } from "./id.js"

export const PEAK_RPC_ID = PLUGIN_ID

export const PauseViewSchema = Schema.Struct({
  sessionID: Schema.String,
  model: Schema.String,
  until: Schema.Number,
  cacheSurvives: Schema.Boolean,
  phase: Schema.Literals(["held", "armed"]),
})
export type PauseView = Schema.Schema.Type<typeof PauseViewSchema>

export const SnapshotSchema = Schema.Struct({
  enabled: Schema.Boolean,
  pauses: Schema.Array(PauseViewSchema),
})
export type Snapshot = Schema.Schema.Type<typeof SnapshotSchema>

export const ToggleResultSchema = Schema.Struct({
  ...SnapshotSchema.fields,
  message: Schema.String,
})
export type ToggleResult = Schema.Schema.Type<typeof ToggleResultSchema>

const decodeSnapshot = Schema.decodeUnknownOption(SnapshotSchema)
const decodeToggleResult = Schema.decodeUnknownOption(ToggleResultSchema)

export const parseSnapshot = (value: unknown): Snapshot | undefined =>
  Option.getOrUndefined(decodeSnapshot(value))

export const parseToggleResult = (value: unknown): ToggleResult | undefined =>
  Option.getOrUndefined(decodeToggleResult(value))

const PauseJson = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    model: { type: "string" },
    until: { type: "number" },
    cacheSurvives: { type: "boolean" },
    phase: { type: "string", enum: ["held", "armed"] },
  },
  required: ["sessionID", "model", "until", "cacheSurvives", "phase"],
  additionalProperties: false,
} as const

const SnapshotJson = {
  type: "object",
  properties: {
    enabled: { type: "boolean" },
    pauses: { type: "array", items: PauseJson },
  },
  required: ["enabled", "pauses"],
  additionalProperties: false,
} as const

const ToggleJson = {
  type: "object",
  properties: {
    ...SnapshotJson.properties,
    message: { type: "string" },
  },
  required: ["enabled", "pauses", "message"],
  additionalProperties: false,
} as const

const InputJson = {
  type: "object",
  properties: { sessionID: { type: "string" } },
  additionalProperties: false,
} as const

export const PeakPauseRpc = Rpc.define({
  id: PEAK_RPC_ID,
  methods: {
    status: { input: InputJson, output: SnapshotJson },
    toggle: { input: InputJson, output: ToggleJson },
  },
  events: {
    changed: { schema: SnapshotJson },
  },
})

export const CHANGED_EVENT = `rpc.${PEAK_RPC_ID}.changed` as const
