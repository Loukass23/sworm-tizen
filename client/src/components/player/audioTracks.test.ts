import { describe, expect, it } from "vitest"
import { readAudioTracks } from "./audioTracks"

/** Build a track as AVPlay reports it. */
function track(
  index: number,
  extra: unknown,
  type = "AUDIO",
): AvPlayTrackInfo {
  return { index, type, extra_info: extra as AvPlayTrackInfo["extra_info"] }
}

describe("readAudioTracks", () => {
  it("reads language and codec from an object extra_info (Samsung's shape)", () => {
    const tracks = readAudioTracks([
      track(0, { language: "eng", codec: "AAC", channels: 2 }),
    ])

    expect(tracks).toHaveLength(1)
    expect(tracks[0]).toMatchObject({
      index: 0,
      language: "eng",
      languageName: "English",
      codec: "AAC",
      channels: "2",
      label: "English",
    })
  })

  it("still accepts a JSON-string extra_info", () => {
    const tracks = readAudioTracks([
      track(1, JSON.stringify({ language: "fre", codec: "AC3" })),
    ])

    expect(tracks[0]).toMatchObject({
      index: 1,
      language: "fre",
      languageName: "French",
      codec: "AC3",
    })
  })

  it("reads alt key spellings (lang / language_code, audio_codec, channel_count)", () => {
    const tracks = readAudioTracks([
      track(2, { lang: "ger", audio_codec: "EAC3", channel_count: "6" }),
    ])

    expect(tracks[0]).toMatchObject({ language: "ger", languageName: "German", codec: "EAC3", channels: "6" })
  })

  it("falls back to the top-level language field", () => {
    const info: AvPlayTrackInfo = { index: 3, type: "AUDIO", language: "spa" }
    expect(readAudioTracks([info])[0]).toMatchObject({ language: "spa", languageName: "Spanish" })
  })

  it("labels an unknown track by its index rather than dropping it", () => {
    const tracks = readAudioTracks([track(4, {})])

    expect(tracks[0]).toMatchObject({
      index: 4,
      language: null,
      languageName: null,
      label: "Track 5",
    })
  })

  it("keeps an unrecognized language code as its uppercased self", () => {
    const tracks = readAudioTracks([track(0, { language: "xyz" })])
    expect(tracks[0].languageName).toBe("XYZ")
    expect(tracks[0].label).toBe("XYZ")
  })

  it("filters out non-audio tracks", () => {
    const tracks = readAudioTracks([
      track(0, { language: "eng" }, "VIDEO"),
      track(1, { language: "eng" }, "AUDIO"),
      track(2, {}, "TEXT"),
    ])

    expect(tracks).toHaveLength(1)
    expect(tracks[0].index).toBe(1)
  })
})
