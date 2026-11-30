/** What kind of file a name says it is: its icon's colour, and what can be done with it. */
export type FileKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'text'
  | 'doc'
  | 'sheet'
  | 'slides'
  | 'archive'
  | 'app'
  | 'other'

const KINDS: [FileKind, string][] = [
  ['image', 'jpg jpeg png gif webp heic heif avif bmp tif tiff svg'],
  ['video', 'mp4 m4v mov mkv webm avi'],
  ['audio', 'mp3 m4a aac wav flac ogg opus'],
  ['pdf', 'pdf'],
  ['text', 'txt md csv log rtf json xml html'],
  ['doc', 'doc docx odt pages epub'],
  ['sheet', 'xls xlsx ods numbers'],
  ['slides', 'ppt pptx odp key'],
  ['archive', 'zip rar 7z gz tar xz bz2'],
  ['app', 'dmg pkg exe msi apk deb rpm appimage iso'],
]

const ext = (name: string) => (/\.([^./\\]+)$/.exec(name)?.[1] ?? '').toLowerCase()

export function fileKind(name: string): FileKind {
  const e = ext(name)
  return KINDS.find(([, list]) => list.split(' ').includes(e))?.[0] ?? 'other'
}

/** The kinds "View" opens; the core (nearby_media.rs) decides, this only draws the button. */
const VIEWABLE =
  'jpg jpeg png gif webp heic heif avif bmp tif tiff mp4 m4v mov mkv webm avi mp3 m4a aac wav flac ogg opus pdf txt md csv log rtf docx xlsx pptx odt ods odp pages numbers key epub zip'.split(
    ' ',
  )
export const viewable = (name: string) => VIEWABLE.includes(ext(name))

/** Photos and videos a small picture can be made of. */
const PICTURED = 'jpg jpeg png gif webp heic heif avif mp4 m4v mov webm'.split(' ')
export const pictured = (name: string) => PICTURED.includes(ext(name))
