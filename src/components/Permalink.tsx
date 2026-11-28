import { useState } from 'react';
import { currentPermalink, copyPermalink, readPermalink } from '../permalink';

export default function Permalink() {
  const [toast, setToast] = useState<string | null>(null);

  const copy = async () => {
    const url = currentPermalink(readPermalink() ?? {
      code: '',
      fileName: '',
      view: 'flow',
      scope: '',
      activeFn: undefined,
      selectedId: null,
      choices: {},
    });
    const ok = await copyPermalink(url);
    setToast(ok ? 'Link copied — share the URL to reopen this script, scope and view.' : 'Link is in the address bar — share it to reopen this script, scope and view.');
    setTimeout(() => setToast(null), 2600);
  };

  return (
    <>
      <button className="btn-ghost permalink" onClick={copy} title="Copy a link that reopens this script, its scope and its view">
        Permalink
      </button>
      {toast && (
        <div className="permalink-toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}
