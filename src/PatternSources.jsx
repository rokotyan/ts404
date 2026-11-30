import { memo, useMemo } from 'react';
import Select from './components/Select.jsx';
import { usePatternFolder } from './usePatternFolder.js';

export default memo(function PatternSources({ patternIndex, onLoadPattern, onError }) {
  const { folderName, entries, directoryInputProps, openFolder } = usePatternFolder({ onError });
  const folderOptions = useMemo(() => entries.map(({ id, label }) => ({ value: id, label })), [entries]);

  function loadFolderPattern(id) {
    const entry = entries.find((item) => item.id === id);
    if (entry) onLoadPattern(entry.filename, () => entry.file.arrayBuffer(), patternIndex);
  }

  return (
    <>
      <button type="button" onClick={openFolder}>Open folder</button>
      <input id="pattern-folder" {...directoryInputProps} />
      {(folderName || folderOptions.length > 0) && (
        <Select className="folder-select" value="" aria-label="Patterns in selected folder"
          placeholder={folderOptions.length ? folderName || 'Folder patterns' : 'No .pat files in ' + folderName}
          title={folderName} options={folderOptions} disabled={!folderOptions.length} onValueChange={loadFolderPattern} />
      )}
    </>
  );
});
