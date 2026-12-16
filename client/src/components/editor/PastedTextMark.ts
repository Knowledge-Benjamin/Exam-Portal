import { Mark, mergeAttributes } from '@tiptap/core';
import { Fragment, Slice, type MarkType, type Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';

function markPastedContent(node: ProseMirrorNode, markType: MarkType): ProseMirrorNode {
  if (node.isInline) return node.mark(markType.create().addToSet(node.marks));
  if (node.isLeaf) return node;
  return node.copy(Fragment.fromArray(
    node.content.content.map((child) => markPastedContent(child, markType)),
  ));
}

export const PastedTextMark = Mark.create({
  name: 'pastedText',
  inclusive: false,

  parseHTML() {
    return [{ tag: 'mark[data-pasted="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['mark', mergeAttributes(HTMLAttributes, { 'data-pasted': 'true' }), 0];
  },

  addProseMirrorPlugins() {
    const markType = this.type;
    return [
      new Plugin({
        props: {
          transformPasted(slice) {
            if (slice.content.size === 0) return slice;
            return new Slice(
              Fragment.fromArray(
                slice.content.content.map((node) => markPastedContent(node, markType)),
              ),
              slice.openStart,
              slice.openEnd,
            );
          },
        },
      }),
    ];
  },
});
