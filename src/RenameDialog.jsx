import { useEffect, useId, useRef } from 'react';
import './rename-dialog.css';

export default function RenameDialog({ title, label, name, placeholder, onRename, onClose }) {
  const dialog = useRef(null);
  const input = useRef(null);
  const titleId = useId();

  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
    input.current.select();
  }, []);

  return (
    <dialog ref={dialog} className="rename-dialog" aria-labelledby={titleId} onClose={onClose}>
      <form onSubmit={(event) => {
        event.preventDefault();
        onRename(input.current.value);
        dialog.current.close();
      }}>
        <h2 id={titleId}>{title}</h2>
        <label>
          {label}
          <input ref={input} type="text" defaultValue={name} placeholder={placeholder} />
        </label>
        <div className="rename-dialog-actions">
          <button type="button" onClick={() => dialog.current.close()}>Cancel</button>
          <button type="submit">Save name</button>
        </div>
      </form>
    </dialog>
  );
}
