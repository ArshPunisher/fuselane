// The helper programs Fuselane can fetch for itself (NOTICE, helpers.rs,
// tether_kit.rs): separate programs from their own projects, not part of
// Fuselane. Settings, About lists them with their licences; TetherKit's
// licence is shown in full there and in its setup. Licence texts stay in English, as written.
import type { HelperId } from './types'

export interface HelperLicence {
  id: HelperId
  name: string
  version: string
  /** Who makes it, as the project names itself. */
  by: string
  licence: string
}

/** The pinned version (tether_kit.rs). */
export const TETHERKIT_VERSION = '0.1.5'

export const TETHERKIT_LICENCE = `MIT License

Copyright (c) 2026 TetherKit contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`

export const HELPERS: HelperLicence[] = [
  { id: 'yt-dlp', name: 'yt-dlp', version: '2026.08.19', by: 'yt-dlp', licence: 'Unlicense' },
  { id: 'ffmpeg', name: 'FFmpeg', version: '9.0.2', by: 'FFmpeg', licence: 'GPL 3.0' },
  { id: 'deno', name: 'Deno', version: '2.9.7', by: 'Deno Land', licence: 'MIT' },
  {
    id: 'tetherkit',
    name: 'TetherKit',
    version: TETHERKIT_VERSION,
    by: 'XiaoMiku01',
    licence: 'MIT',
  },
]
