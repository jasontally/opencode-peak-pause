import { Rpc } from "@opencode/plugin/rpc"
import { Option, Schema } from "effect"
import { PLUGIN_ID } from "./id.js"

export const PEAK_RPC_ID = PLUGIN_ID

export const PauseViewSchema = Schema.Struct({
  sessionID: Schema.String,
  model: Schema.String,
  until: Schema.Number,
})
export type PauseView = Schema.Schema.Type<typeof PauseViewSchema>

export const SnapshotSchema = Schema.Struct({
  enabled: Schema.Boolean,
  pauses: Schema.Array(PauseViewSchema),
})
export type Snapshot = Schema.Schema.Type<typeof SnapshotSchema>

export const NoticeSchema = Schema.Struct({
  sessionID: Schema.String,
  reason: Schema.String,
})
export type Notice = Schema.Schema.Type<typeof NoticeSchema>

export const ToggleResultSchema = Schema.Struct({
  ...SnapshotSchema.fields,
  message: Schema.String,
})
export type ToggleResult = Schema.Schema.Type<typeof ToggleResultSchema>

const decodeSnapshot = Schema.decodeUnknownOption(SnapshotSchema)
const decodeToggleResult = Schema.decodeUnknownOption(ToggleResultSchema)
const decodeNotice = Schema.decodeUnknownOption(NoticeSchema)

export const parseSnapshot = (value: unknown): Snapshot | undefined =>
  Option.getOrUndefined(decodeSnapshot(value))

export const parseToggleResult = (value: unknown): ToggleResult | undefined =>
  Option.getOrUndefined(decodeToggleResult(value))

export const parseNotice = (value: unknown): Notice | undefined =>
  Option.getOrUndefined(decodeNotice(value))

const PauseJson = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    model: { type: "string" },
    until: { type: "number" },
  },
  required: ["sessionID", "model", "until"],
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

const NoticeJson = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    reason: { type: "string" },
  },
  required: ["sessionID", "reason"],
  additionalProperties: false,
} as const

const InputJson = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    action: { type: "string", enum: ["on", "off"] },
  },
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
    notice: { schema: NoticeJson },
  },
})

export const CHANGED_EVENT = `rpc.${PEAK_RPC_ID}.changed` as const
export const NOTICE_EVENT = `rpc.${PEAK_RPC_ID}.notice` as const
