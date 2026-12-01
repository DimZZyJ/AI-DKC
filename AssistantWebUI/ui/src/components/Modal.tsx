import { useEffect, useRef } from 'react';

export type ModalContent = { title: string; body: string[] };

export function Modal({ content, onClose }: { content: ModalContent | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (content && !dialog.open) dialog.showModal();
    if (!content && dialog.open) dialog.close();
  }, [content]);

  return (
    <dialog ref={ref} onClose={onClose}>
      <h2>{content?.title}</h2>
      <div>{content?.body.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div>
      <form method="dialog">
        <button className="soft">Закрыть</button>
      </form>
    </dialog>
  );
}
