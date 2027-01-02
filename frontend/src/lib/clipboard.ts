// What was copied, as a picture or as text. Call it straight from a tap: Safari refuses
// otherwise, and it asks the person once for each call.

/** A copied picture, or else the copied text. An empty string when there is neither, or when
 *  the browser or the person refused. */
export async function readClipboard(imageName: string): Promise<File | string> {
  const clipboard = navigator.clipboard;
  try {
    if (!clipboard?.read) return (await clipboard?.readText?.()) ?? '';
    const items = await clipboard.read();
    // A picture copied from a web page brings its address along as text, so pictures go first.
    for (const item of items) {
      const type = item.types.find((one) => one.startsWith('image/'));
      if (type) {
        const extension = type.slice('image/'.length);
        return new File([await item.getType(type)], `${imageName}.${extension}`, { type });
      }
    }
    for (const item of items) {
      if (item.types.includes('text/plain')) return await (await item.getType('text/plain')).text();
    }
    return '';
  } catch {
    return '';
  }
}
