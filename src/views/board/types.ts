import type { Edge as FlowEdge, Node as FlowNode } from "@xyflow/react";
import type { Entity, NoteItem } from "../../engine/types";
import type { PhotoItem } from "../../store/merge";

export interface EntityNodeData extends Record<string, unknown> {
  entity: Entity;
  /** can be pivoted and nothing has been found from it yet in this case */
  lead: boolean;
  pinned: boolean;
  /** marked as a target of the investigation */
  target: boolean;
  /** the tags a person gave it; the same array while they do not change */
  tags: readonly string[];
}
export interface NoteNodeData extends Record<string, unknown> {
  note: NoteItem;
  /** the case the note is in; a duplicated case keeps its note ids, so the id alone does not say */
  caseId: string;
}
export interface ImageNodeData extends Record<string, unknown> {
  image: PhotoItem;
  /** another photo in the case that shows the same picture */
  twin?: { name: string; sameFile: boolean };
}

export type EntityNodeT = FlowNode<EntityNodeData, "entity">;
export type NoteNodeT = FlowNode<NoteNodeData, "note">;
export type ImageNodeT = FlowNode<ImageNodeData, "image">;
export type BoardNode = EntityNodeT | NoteNodeT | ImageNodeT;

export interface WireData extends Record<string, unknown> {
  label?: string;
  /** drawn by hand */
  manual?: boolean;
}
export type WireEdgeT = FlowEdge<WireData, "wire">;

/** Below this zoom the board switches from cards to the schematic tiles. */
export const LOD_ZOOM = 0.6;
