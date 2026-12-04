import { useCallback, useEffect, useState } from 'react';
import { apiJson } from './api.js';

/** Server-side sources (indexed PDFs) for a deck's notebook. */
export function useNotebook(notebookId) {
  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!notebookId) return;
    setLoading(true);
    try {
      const nb = await apiJson(`/notebooks/${encodeURIComponent(notebookId)}`);
      setDocuments(nb.documents ?? []);
      setError('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [notebookId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { documents, loading, error, refresh };
}
