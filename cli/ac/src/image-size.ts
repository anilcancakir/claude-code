import { closeSync, openSync, readSync } from "node:fs";

/** The size of a picture as it is shown, after its EXIF orientation is applied. */
export interface ImageSize {
    /** Pixels, upright: the stored height for orientations 5 to 8. */
    readonly width: number;
    /** Pixels, upright: the stored width for orientations 5 to 8. */
    readonly height: number;
    /** The EXIF orientation, 1 to 8; 1 when the file has no readable one. */
    readonly orientation: number;
}

export class ImageSizeError extends Error {
    constructor(path: string, reason: string) {
        super(`${path}: ${reason}`);
        this.name = "ImageSizeError";
    }
}

/** The file being read, in the pieces the format parsers ask for. */
interface Source {
    /** Exactly `length` bytes at `offset`; a file that ends first throws as truncated. */
    read(offset: number, length: number): Buffer;
    fail(reason: string): never;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IHDR_END = 8 + 8 + 13 + 4;
const EXIF_HEADER = Buffer.from("Exif\0\0", "latin1");
/** IFD0 sits at the start of an EXIF block, so a chunk that claims gigabytes is never loaded whole. */
const MAX_EXIF_BYTES = 64 * 1024;
const ORIENTATION_TAG = 0x0112;
/** The VP8X flag that says an EXIF chunk follows. */
const WEBP_EXIF_FLAG = 0x08;
const TIFF_SHORT = 3;

/**
 * Reads the upright size of a PNG, JPEG or WebP file, told apart by their bytes. Only headers and metadata are
 * read; image data is skipped over, so a file cut off inside it still reports a size.
 *
 * A PNG `eXIf` chunk is honoured when it comes before the image data, else the orientation is 1.
 *
 * @throws ImageSizeError for another format, or a truncated or malformed header. An EXIF block that cannot be
 * parsed is not an error: the picture still has a size, and the orientation is 1.
 */
export function readImageSize(path: string): ImageSize {
    const descriptor = openSync(path, "r");
    try {
        const source: Source = {
            read(offset, length) {
                const bytes = readUpTo(descriptor, offset, length);
                if (bytes.length < length) {
                    this.fail("the file is truncated");
                }
                return bytes;
            },
            fail(reason) {
                throw new ImageSizeError(path, reason);
            },
        };
        const { width, height, orientation } = readStored(source, readUpTo(descriptor, 0, 12));
        if (width === 0 || height === 0) {
            source.fail("the width or height is zero");
        }

        // Orientations 5 to 8 turn the picture a quarter, so the stored sides trade places.
        return orientation >= 5
            ? { width: height, height: width, orientation }
            : { width, height, orientation };
    } finally {
        closeSync(descriptor);
    }
}

function readUpTo(descriptor: number, offset: number, length: number): Buffer {
    const buffer = Buffer.alloc(length);
    let filled = 0;
    while (filled < length) {
        const count = readSync(descriptor, buffer, filled, length - filled, offset + filled);
        if (count === 0) {
            break;
        }
        filled += count;
    }
    return buffer.subarray(0, filled);
}

/** The size as stored, before the orientation turns it. */
function readStored(source: Source, magic: Buffer): ImageSize {
    if (magic.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
        return readPng(source);
    }
    if (magic[0] === 0xff && magic[1] === 0xd8) {
        return readJpeg(source);
    }
    if (magic.toString("latin1", 0, 4) === "RIFF" && magic.toString("latin1", 8, 12) === "WEBP") {
        return readWebp(source);
    }
    return source.fail("not a PNG, JPEG or WebP file");
}

function readPng(source: Source): ImageSize {
    const header = source.read(PNG_SIGNATURE.length, PNG_IHDR_END - PNG_SIGNATURE.length);
    if (header.readUInt32BE(0) !== 13 || header.toString("latin1", 4, 8) !== "IHDR") {
        source.fail("the first PNG chunk is not IHDR");
    }
    return {
        width: header.readUInt32BE(8),
        height: header.readUInt32BE(12),
        orientation: pngOrientation(source),
    };
}

function pngOrientation(source: Source): number {
    for (let offset = PNG_IHDR_END; ;) {
        const chunk = source.read(offset, 8);
        const length = chunk.readUInt32BE(0);
        const type = chunk.toString("latin1", 4, 8);
        if (type === "IDAT" || type === "IEND") {
            return 1;
        }
        if (type === "eXIf") {
            return exifOrientation(source.read(offset + 8, Math.min(length, MAX_EXIF_BYTES)));
        }
        offset += 12 + length;
    }
}

/** Walks the markers after SOI up to the first frame header; every turn moves forward, so the walk ends. */
function readJpeg(source: Source): ImageSize {
    let orientation: number | undefined;
    for (let offset = 2; ;) {
        const head = source.read(offset, 2);
        const marker = head.readUInt8(1);
        if (head.readUInt8(0) !== 0xff) {
            source.fail("expected a JPEG marker");
        }
        // 1. Fill bytes and the markers that stand alone carry no length.
        if (marker === 0xff) {
            offset += 1;
            continue;
        }
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
            offset += 2;
            continue;
        }
        if (marker === 0x00 || marker === 0xd9 || marker === 0xda) {
            source.fail("no JPEG frame header before the image data");
        }

        // 2. The length counts its own two bytes.
        const length = source.read(offset + 2, 2).readUInt16BE(0);
        if (length < 2) {
            source.fail("a JPEG segment is shorter than its length field");
        }

        // 3. SOF0 to SOF15 hold the size; C4, C8 and CC share the range but are other segments.
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            if (length < 7) {
                source.fail("the JPEG frame header is too short");
            }
            const frame = source.read(offset + 4, 5);
            return {
                width: frame.readUInt16BE(3),
                height: frame.readUInt16BE(1),
                orientation: orientation ?? 1,
            };
        }

        // 4. APP1 also carries XMP, so only the Exif one counts.
        if (marker === 0xe1 && orientation === undefined) {
            const payload = source.read(offset + 4, length - 2);
            if (payload.subarray(0, EXIF_HEADER.length).equals(EXIF_HEADER)) {
                orientation = exifOrientation(payload.subarray(EXIF_HEADER.length));
            }
        }
        offset += 2 + length;
    }
}

function readWebp(source: Source): ImageSize {
    const chunk = source.read(12, 8);
    const type = chunk.toString("latin1", 0, 4);

    if (type === "VP8 ") {
        const frame = source.read(20, 10);
        // Only a key frame, marked by a clear low bit and this start code, states the size.
        if ((frame.readUInt8(0) & 1) !== 0 || frame.readUIntBE(3, 3) !== 0x9d012a) {
            source.fail("the VP8 stream does not start with a key frame");
        }
        return {
            width: frame.readUInt16LE(6) & 0x3fff,
            height: frame.readUInt16LE(8) & 0x3fff,
            orientation: 1,
        };
    }

    if (type === "VP8L") {
        const stream = source.read(20, 5);
        if (stream.readUInt8(0) !== 0x2f) {
            source.fail("the VP8L signature is missing");
        }
        const bits = stream.readUInt32LE(1);
        return {
            width: (bits & 0x3fff) + 1,
            height: ((bits >>> 14) & 0x3fff) + 1,
            orientation: 1,
        };
    }

    if (type === "VP8X") {
        if (chunk.readUInt32LE(4) < 10) {
            source.fail("the VP8X chunk is too short");
        }
        const canvas = source.read(20, 10);
        const orientation = (canvas.readUInt8(0) & WEBP_EXIF_FLAG) === 0 ? 1 : webpOrientation(source);
        if (orientation !== 1) {
            // Chrome shows a WebP as stored, Pillow and the trainers on it turn it, so no label would fit both.
            source.fail(`EXIF orientation ${orientation} in a WebP, which browsers ignore and trainers apply; `
                + "save the picture upright first");
        }
        return {
            width: canvas.readUIntLE(4, 3) + 1,
            height: canvas.readUIntLE(7, 3) + 1,
            orientation,
        };
    }

    return source.fail("the first WebP chunk is not VP8, VP8L or VP8X");
}

/** The orientation in the EXIF chunk behind the VP8X one; 1 without such a chunk. */
function webpOrientation(source: Source): number {
    const end = source.read(4, 4).readUInt32LE(0) + 8;
    let offset = 12;
    while (offset + 8 <= end) {
        const header = source.read(offset, 8);
        const length = header.readUInt32LE(4);
        if (header.toString("latin1", 0, 4) === "EXIF") {
            const payload = source.read(offset + 8, length);
            const prefixed = payload.subarray(0, EXIF_HEADER.length).equals(EXIF_HEADER);
            return exifOrientation(prefixed ? payload.subarray(EXIF_HEADER.length) : payload);
        }
        // Chunks are padded to an even length.
        offset += 8 + length + (length % 2);
    }
    return 1;
}

/** The Orientation tag of IFD0 in a TIFF block of either byte order; 1 when it cannot be read. */
function exifOrientation(tiff: Buffer): number {
    const order = tiff.toString("latin1", 0, 2);
    if (tiff.length < 8 || (order !== "II" && order !== "MM")) {
        return 1;
    }
    const little = order === "II";
    const uint16 = (at: number): number => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
    const directory = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
    if (uint16(2) !== 42 || directory + 2 > tiff.length) {
        return 1;
    }

    const count = uint16(directory);
    for (let index = 0; index < count; index += 1) {
        const entry = directory + 2 + index * 12;
        if (entry + 12 > tiff.length) {
            break;
        }
        if (uint16(entry) === ORIENTATION_TAG) {
            const value = uint16(entry + 8);
            return uint16(entry + 2) === TIFF_SHORT && value >= 1 && value <= 8 ? value : 1;
        }
    }
    return 1;
}
