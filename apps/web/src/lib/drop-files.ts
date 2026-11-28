export interface DroppedFile {
  file: File;
  relativePath: string;
}

async function walkEntry(
  entry: FileSystemEntry,
  parentPath: string,
  collected: DroppedFile[],
): Promise<void> {
  if (entry.isFile) {
    // SAFETY: entry.isFile guarantees FileSystemFileEntry per File and Directory Entries API.
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File>((resolve, reject) => fileEntry.file(resolve, reject));

    collected.push({
      file,
      relativePath: parentPath ? `${parentPath}/${entry.name}` : entry.name,
    });

    return;
  }

  if (!entry.isDirectory) return;

  // SAFETY: entry.isDirectory guarantees FileSystemDirectoryEntry per File and Directory Entries API.
  const dirEntry = entry as FileSystemDirectoryEntry;
  const reader = dirEntry.createReader();
  const dirPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;

  while (true) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );

    if (batch.length === 0) break;

    for (const child of batch) {
      await walkEntry(child, dirPath, collected);
    }
  }
}

/**
 * Collects dropped files, walking dropped folders recursively so their structure
 * is preserved in the upload keys. Falls back to the flat file list.
 */
export async function collectDroppedFiles(
  dataTransfer: DataTransfer,
): Promise<DroppedFile[] | File[] | null> {
  // Read everything synchronously: DataTransfer is emptied once the drop handler yields.
  const items = dataTransfer.items;
  const files = Array.from(dataTransfer.files);

  if (items && items.length > 0 && items[0]?.webkitGetAsEntry instanceof Function) {
    const entries: FileSystemEntry[] = [];

    for (let i = 0; i < items.length; i++) {
      const entry = items[i]?.webkitGetAsEntry();

      if (entry) entries.push(entry);
    }

    if (entries.length > 0) {
      const collected: DroppedFile[] = [];

      for (const entry of entries) {
        await walkEntry(entry, "", collected);
      }

      if (collected.length > 0) return collected;
    }
  }

  return files.length > 0 ? files : null;
}
