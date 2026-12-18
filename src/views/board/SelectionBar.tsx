import { memo } from "react";
import { NodeToolbar, Position } from "@xyflow/react";
import { motion } from "motion/react";
import { ArrowSquareOut, Copy, EyeSlash, LineSegment, PushPin, PushPinSlash, ShareNetwork, Tag, Target, Trash } from "@phosphor-icons/react";
import { useCanPivot } from "../../lib/entity";
import { useApp } from "../../store/app";
import { IconButton } from "../../ui/controls";
import { startLinking, useBoardUI } from "./boardStore";
import { askTag, copyText, hideOnBoard, openLink, removeFromCase } from "./actions";

/** Quick actions that pop up just above the one selected entity. */
function SelectionBarView({ id }: { id: string }) {
  const e = useApp((s) => s.doc.entities[id]);
  const pinned = useApp((s) => s.doc.pinned.includes(id));
  const target = useApp((s) => !!s.doc.targets?.includes(id));
  const online = useApp((s) => s.backend.status === "online");
  const visible = useBoardUI((s) => !s.multi && !s.dragging);
  const canPivot = useCanPivot();
  if (!e) return null;
  const pivot = canPivot(e);

  return (
    <NodeToolbar nodeId={id} isVisible={visible} position={Position.Top} offset={14}>
      <motion.div
        key={id}
        initial={{ opacity: 0, y: 8, scale: 0.9 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: "spring", stiffness: 620, damping: 30 }}
        className="flex items-center gap-0.5 rounded-tile p-1 floating"
        role="toolbar"
        aria-label={`Actions for ${e.label}`}
      >
        <IconButton
          icon={ShareNetwork}
          label={!pivot ? "This kind of result cannot be expanded" : online ? "Expand with every source" : "Expand needs the lookup engine"}
          hint={pivot && online ? "E" : undefined}
          tipSide="top"
          size={28}
          disabled={!pivot || !online}
          className="disabled:opacity-35"
          onClick={() => useApp.getState().expand(id)}
        />
        <IconButton
          icon={ArrowSquareOut}
          label={e.url ? "Open link" : "No link to open"}
          tipSide="top"
          size={28}
          disabled={!e.url}
          className="disabled:opacity-35"
          onClick={() => e.url && void openLink(e.url)}
        />
        <IconButton icon={Copy} label="Copy value" hint="Ctrl C" tipSide="top" size={28} onClick={() => void copyText(e.value, "Copied to the clipboard")} />
        <IconButton
          icon={pinned ? PushPinSlash : PushPin}
          label={pinned ? "Unpin" : "Pin"}
          tipSide="top"
          size={28}
          active={pinned}
          onClick={() => useApp.getState().togglePin(id)}
        />
        <span className="mx-0.5 h-4 w-px bg-wire" />
        <IconButton
          icon={Target}
          label={target ? "No longer a target" : "Mark as target"}
          tipSide="top"
          size={28}
          active={target}
          onClick={() => useApp.getState().setTarget([id], !target)}
        />
        <IconButton icon={Tag} label="Add a tag" tipSide="top" size={28} onClick={() => void askTag([id])} />
        <IconButton icon={LineSegment} label="Link to another card" hint="L" tipSide="top" size={28} onClick={() => startLinking(id)} />
        <IconButton icon={EyeSlash} label="Hide on the board" hint="H" tipSide="top" size={28} onClick={() => hideOnBoard([id])} />
        <span className="mx-0.5 h-4 w-px bg-wire" />
        <IconButton icon={Trash} label="Remove from case" hint="Del" tipSide="top" size={28} className="hover:!text-alarm" onClick={() => void removeFromCase([id])} />
      </motion.div>
    </NodeToolbar>
  );
}

export const SelectionBar = memo(SelectionBarView);
