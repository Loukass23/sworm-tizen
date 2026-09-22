import { crc32, deflateRawSync } from "node:zlib"
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, relative, sep } from "node:path"

/**
 * Dependency-free WGT (ZIP) writer.
 *
 * A `.wgt` is a ZIP archive with `config.xml` at the root. This produces an
 * UNSIGNED archive — it must be signed (Tizen Studio "Run As", or the Tizen
 * CLI `package` command with a security profile) before a TV will install it.
 */

function collectFiles(root, exclude) {
  const files = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      const rel = relative(root, full).split(sep).join("/")
      if (exclude.some((pattern) => rel === pattern || rel.startsWith(`${pattern}/`))) continue
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) files.push({ full, rel })
    }
  }
  walk(root)
  return files.sort((a, b) => a.rel.localeCompare(b.rel))
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear())
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  return { dosTime, dosDate }
}

/**
 * @param {{ sourceDir: string, outputPath: string, exclude?: string[] }} options
 * @returns {{ count: number, files: string[], bytes: number }}
 */
export function createWgt({ sourceDir, outputPath, exclude = [] }) {
  const files = collectFiles(sourceDir, exclude)
  if (files.length === 0) {
    throw new Error(`No files found under ${sourceDir}`)
  }

  const localParts = []
  const centralDirectory = []
  let offset = 0

  for (const file of files) {
    const data = readFileSync(file.full)
    const compressed = deflateRawSync(data, { level: 9 })
    const crc = crc32(data) >>> 0
    const name = Buffer.from(file.rel, "utf8")
    const { dosTime, dosDate } = dosDateTime(statSync(file.full).mtime)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8 filenames
    local.writeUInt16LE(8, 8) // deflate
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)

    localParts.push(local, name, compressed)
    centralDirectory.push({
      name,
      crc,
      compressedLength: compressed.length,
      uncompressedLength: data.length,
      offset,
      dosTime,
      dosDate,
    })
    offset += local.length + name.length + compressed.length
  }

  const centralOffset = offset
  const centralParts = []
  let centralSize = 0

  for (const entry of centralDirectory) {
    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(0x0800, 8)
    header.writeUInt16LE(8, 10)
    header.writeUInt16LE(entry.dosTime, 12)
    header.writeUInt16LE(entry.dosDate, 14)
    header.writeUInt32LE(entry.crc, 16)
    header.writeUInt32LE(entry.compressedLength, 20)
    header.writeUInt32LE(entry.uncompressedLength, 24)
    header.writeUInt16LE(entry.name.length, 28)
    header.writeUInt16LE(0, 30)
    header.writeUInt16LE(0, 32)
    header.writeUInt16LE(0, 34)
    header.writeUInt16LE(0, 36)
    header.writeUInt32LE(0, 38)
    header.writeUInt32LE(entry.offset, 42)
    centralParts.push(header, entry.name)
    centralSize += header.length + entry.name.length
  }

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(centralDirectory.length, 8)
  eocd.writeUInt16LE(centralDirectory.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(centralOffset, 16)
  eocd.writeUInt16LE(0, 20)

  const archive = Buffer.concat([...localParts, ...centralParts, eocd])
  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(outputPath, archive)

  return { count: files.length, files: files.map((file) => file.rel), bytes: archive.length }
}
