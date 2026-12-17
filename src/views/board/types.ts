import type { Edge as FlowEdge, Node as FlowNode } from "@xyflow/react";
import type { Entity, ImageItem, NoteItem } from "../../engine/types";

export interface EntityNodeData extends Record<string, unknown> {
  entity: Entity;
  /** can be pivoted and nothing has been found from it yet in this case */
  lead: boolean;
  pinned: boolean;
}
export interface NoteNodeData extends Record<string, unknown> {
  note: NoteItem;
  /** the case the note is in; a duplicated case keeps its note ids, so the id alone does not say */
  caseId: string;
}
export interface ImageNodeData extends Record<string, unknown> {
  image: ImageItem;
}

export type EntityNodeT = FlowNode<EntityNodeData, "entity">;
export type NoteNodeT = FlowNode<NoteNodeData, "note">;
export type ImageNodeT = FlowNode<ImageNodeData, "image">;
export type BoardNode = EntityNodeT | NoteNodeT | ImageNodeT;

export interface WireData extends Record<string, unknown> {
  label?: string;
}
export type WireEdgeT = FlowEdge<WireData, "wire">;

/** Below this zoom the board switches from cards to the schematic tiles. */
export const LOD_ZOOM = 0.6;
