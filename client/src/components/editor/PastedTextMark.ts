import { Mark, mergeAttributes } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';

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
          handlePaste(view, event, slice) {
            if (!event.clipboardData?.getData('text/plain')) return false;

            const from = view.state.selection.from;
            const transaction = view.state.tr.replaceSelection(slice);
            const to = transaction.selection.from;
            if (to > from) transaction.addMark(from, to, markType.create());
            view.dispatch(transaction);
            return true;
          },
        },
      }),
    ];
  },
});
