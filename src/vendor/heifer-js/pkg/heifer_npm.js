/**
 * A decoded RGBA image.
 */
export class Decoded {
    static __wrap(ptr) {
        const obj = Object.create(Decoded.prototype);
        obj.__wbg_ptr = ptr;
        DecodedFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DecodedFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_decoded_free(ptr, 0);
    }
    /**
     * Moves out the RGBA pixels and frees the image.
     * @returns {Uint8Array}
     */
    into_rgba() {
        const ptr = this.__destroy_into_raw();
        const ret = wasm.decoded_into_rgba(ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Height in pixels.
     * @returns {number}
     */
    get height() {
        const ret = wasm.__wbg_get_decoded_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Width in pixels.
     * @returns {number}
     */
    get width() {
        const ret = wasm.__wbg_get_decoded_width(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Height in pixels.
     * @param {number} arg0
     */
    set height(arg0) {
        wasm.__wbg_set_decoded_height(this.__wbg_ptr, arg0);
    }
    /**
     * Width in pixels.
     * @param {number} arg0
     */
    set width(arg0) {
        wasm.__wbg_set_decoded_width(this.__wbg_ptr, arg0);
    }
}
if (Symbol.dispose) Decoded.prototype[Symbol.dispose] = Decoded.prototype.free;

/**
 * Container header summary without decoded pixel payloads.
 */
export class ImageInfo {
    static __wrap(ptr) {
        const obj = Object.create(ImageInfo.prototype);
        obj.__wbg_ptr = ptr;
        ImageInfoFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        ImageInfoFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_imageinfo_free(ptr, 0);
    }
    /**
     * Coded bit depth per component.
     * @returns {number}
     */
    get bit_depth() {
        const ret = wasm.__wbg_get_imageinfo_bit_depth(this.__wbg_ptr);
        return ret;
    }
    /**
     * Whether the image carries an alpha plane.
     * @returns {boolean}
     */
    get has_alpha() {
        const ret = wasm.__wbg_get_imageinfo_has_alpha(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Whether the file contains a still primary image (`pitm`).
     * @returns {boolean}
     */
    get has_primary_image() {
        const ret = wasm.__wbg_get_imageinfo_has_primary_image(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Whether the file contains an image sequence track (`moov`/`trak`).
     * @returns {boolean}
     */
    get has_sequence() {
        const ret = wasm.__wbg_get_imageinfo_has_sequence(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Display height in pixels (after transforms).
     * @returns {number}
     */
    get height() {
        const ret = wasm.__wbg_get_imageinfo_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Display width in pixels (after transforms).
     * @returns {number}
     */
    get width() {
        const ret = wasm.__wbg_get_imageinfo_width(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * Primary item or sequence coding type, e.g. `"hvc1"`, `"grid"`, or `"av01"`.
     * @returns {string}
     */
    item_type() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.imageinfo_item_type(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Container kind: `"heic"`, `"heif"`, `"avif"`, or `"sequence"`.
     * @returns {string}
     */
    kind() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.imageinfo_kind(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Four-character major brand (`ftyp`), e.g. `"heic"`.
     * @returns {string}
     */
    major_brand() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.imageinfo_major_brand(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Coded bit depth per component.
     * @param {number} arg0
     */
    set bit_depth(arg0) {
        wasm.__wbg_set_imageinfo_bit_depth(this.__wbg_ptr, arg0);
    }
    /**
     * Whether the image carries an alpha plane.
     * @param {boolean} arg0
     */
    set has_alpha(arg0) {
        wasm.__wbg_set_imageinfo_has_alpha(this.__wbg_ptr, arg0);
    }
    /**
     * Whether the file contains a still primary image (`pitm`).
     * @param {boolean} arg0
     */
    set has_primary_image(arg0) {
        wasm.__wbg_set_imageinfo_has_primary_image(this.__wbg_ptr, arg0);
    }
    /**
     * Whether the file contains an image sequence track (`moov`/`trak`).
     * @param {boolean} arg0
     */
    set has_sequence(arg0) {
        wasm.__wbg_set_imageinfo_has_sequence(this.__wbg_ptr, arg0);
    }
    /**
     * Display height in pixels (after transforms).
     * @param {number} arg0
     */
    set height(arg0) {
        wasm.__wbg_set_imageinfo_height(this.__wbg_ptr, arg0);
    }
    /**
     * Display width in pixels (after transforms).
     * @param {number} arg0
     */
    set width(arg0) {
        wasm.__wbg_set_imageinfo_width(this.__wbg_ptr, arg0);
    }
}
if (Symbol.dispose) ImageInfo.prototype[Symbol.dispose] = ImageInfo.prototype.free;

/**
 * Extracted metadata and parsed EXIF summary.
 */
export class Metadata {
    static __wrap(ptr) {
        const obj = Object.create(Metadata.prototype);
        obj.__wbg_ptr = ptr;
        MetadataFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        MetadataFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_metadata_free(ptr, 0);
    }
    /**
     * Whether the EXIF payload indicates a GPS IFD (`0x8825`).
     * @returns {boolean}
     */
    get has_gps() {
        const ret = wasm.__wbg_get_metadata_has_gps(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Capture date/time (`DateTimeOriginal` or `DateTime`), if present.
     * @returns {string | undefined}
     */
    date_time() {
        const ret = wasm.metadata_date_time(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]);
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Camera manufacturer, if present.
     * @returns {string | undefined}
     */
    make() {
        const ret = wasm.metadata_make(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]);
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Camera model, if present.
     * @returns {string | undefined}
     */
    model() {
        const ret = wasm.metadata_model(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]);
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * EXIF orientation (`1..=8`), if present.
     * @returns {number | undefined}
     */
    orientation() {
        const ret = wasm.metadata_orientation(this.__wbg_ptr);
        return ret === 0xFFFFFF ? undefined : ret;
    }
    /**
     * Software tag, if present.
     * @returns {string | undefined}
     */
    software() {
        const ret = wasm.metadata_software(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]);
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Moves out the raw EXIF TIFF payload.
     * @returns {Uint8Array | undefined}
     */
    take_exif() {
        const ret = wasm.metadata_take_exif(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Moves out the raw ICC profile bytes.
     * @returns {Uint8Array | undefined}
     */
    take_icc_profile() {
        const ret = wasm.metadata_take_icc_profile(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Moves out the raw IPTC-IIM payload.
     * @returns {Uint8Array | undefined}
     */
    take_iptc() {
        const ret = wasm.metadata_take_iptc(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Moves out the raw XMP XML payload.
     * @returns {Uint8Array | undefined}
     */
    take_xmp() {
        const ret = wasm.metadata_take_xmp(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Whether the EXIF payload indicates a GPS IFD (`0x8825`).
     * @param {boolean} arg0
     */
    set has_gps(arg0) {
        wasm.__wbg_set_metadata_has_gps(this.__wbg_ptr, arg0);
    }
}
if (Symbol.dispose) Metadata.prototype[Symbol.dispose] = Metadata.prototype.free;

/**
 * Decodes the primary image of a HEIC/HEIF file to 8-bit sRGB RGBA.
 * @param {Uint8Array} bytes
 * @returns {Decoded}
 */
export function decode(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.decode(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return Decoded.__wrap(ret[0]);
}

/**
 * Decodes every top-level image of a HEIC/HEIF file to 8-bit sRGB RGBA.
 * @param {Uint8Array} bytes
 * @returns {Decoded[]}
 */
export function decode_all(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.decode_all(ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayJsValueFromWasm0(ret[0], ret[1]);
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v2;
}

/**
 * Decodes the primary image of a HEIC/HEIF file to 8-bit Display P3 RGBA.
 * @param {Uint8Array} bytes
 * @returns {Decoded}
 */
export function decode_display_p3(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.decode_display_p3(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return Decoded.__wrap(ret[0]);
}

/**
 * Decodes a bounded-memory preview fitting inside `max_width × max_height` (in sRGB RGBA8).
 * @param {Uint8Array} bytes
 * @param {number} max_width
 * @param {number} max_height
 * @param {number | null} [max_canvas_pixels]
 * @returns {Decoded}
 */
export function decode_preview(bytes, max_width, max_height, max_canvas_pixels) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.decode_preview(ptr0, len0, max_width, max_height, !isLikeNone(max_canvas_pixels), isLikeNone(max_canvas_pixels) ? 0 : max_canvas_pixels);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return Decoded.__wrap(ret[0]);
}

/**
 * Decodes a rectangular region of interest `(x, y, width, height)` in post-transform display
 * coordinates (in sRGB RGBA8), decoding only intersecting grid tiles when possible.
 * @param {Uint8Array} bytes
 * @param {number} x
 * @param {number} y
 * @param {number} width
 * @param {number} height
 * @returns {Decoded}
 */
export function decode_region(bytes, x, y, width, height) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.decode_region(ptr0, len0, x, y, width, height);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return Decoded.__wrap(ret[0]);
}

/**
 * Reads container dimensions, bit depth, alpha presence, and format without decoding pixels.
 * @param {Uint8Array} bytes
 * @returns {ImageInfo}
 */
export function read_info(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.read_info(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ImageInfo.__wrap(ret[0]);
}

/**
 * Reads EXIF, XMP, IPTC, ICC profile, and common camera summary tags without decoding pixels.
 * @param {Uint8Array} bytes
 * @returns {Metadata}
 */
export function read_metadata(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.read_metadata(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return Metadata.__wrap(ret[0]);
}

/**
 * Losslessly edits or removes EXIF, XMP, and IPTC metadata without re-encoding pixels.
 *
 * Modes: `0` = keep, `1` = replace, `2` = remove.
 * @param {Uint8Array} bytes
 * @param {number} exif_mode
 * @param {Uint8Array | null | undefined} exif_bytes
 * @param {number} xmp_mode
 * @param {Uint8Array | null | undefined} xmp_bytes
 * @param {number} iptc_mode
 * @param {Uint8Array | null | undefined} iptc_bytes
 * @param {boolean} strip_gps
 * @returns {Uint8Array}
 */
export function remux_metadata(bytes, exif_mode, exif_bytes, xmp_mode, xmp_bytes, iptc_mode, iptc_bytes, strip_gps) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    var ptr1 = isLikeNone(exif_bytes) ? 0 : passArray8ToWasm0(exif_bytes, wasm.__wbindgen_malloc);
    var len1 = WASM_VECTOR_LEN;
    var ptr2 = isLikeNone(xmp_bytes) ? 0 : passArray8ToWasm0(xmp_bytes, wasm.__wbindgen_malloc);
    var len2 = WASM_VECTOR_LEN;
    var ptr3 = isLikeNone(iptc_bytes) ? 0 : passArray8ToWasm0(iptc_bytes, wasm.__wbindgen_malloc);
    var len3 = WASM_VECTOR_LEN;
    const ret = wasm.remux_metadata(ptr0, len0, exif_mode, ptr1, len1, xmp_mode, ptr2, len2, iptc_mode, ptr3, len3, strip_gps);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v5 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v5;
}

/**
 * Losslessly strips GPS location tags from the primary image's EXIF without re-encoding pixels.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function strip_gps(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.strip_gps(ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v2;
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_30c8987f7c2ed4e2: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg___wbindgen_throw_41e9ee4f547fc59a: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_decoded_new: function(arg0) {
            const ret = Decoded.__wrap(arg0);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            const offset = table.grow(4);
            table.set(0, undefined);
            table.set(offset + 0, undefined);
            table.set(offset + 1, null);
            table.set(offset + 2, true);
            table.set(offset + 3, false);
        },
    };
    return {
        __proto__: null,
        "./heifer_npm_bg.js": import0,
    };
}

const DecodedFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_decoded_free(ptr, 1));
const ImageInfoFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_imageinfo_free(ptr, 1));
const MetadataFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_metadata_free(ptr, 1));

function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
    }
    wasm.__externref_drop_slice(ptr, len);
    return result;
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

function getStringFromWasm0(ptr, len) {
    return decodeText(ptr >>> 0, len);
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedDataViewMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;


    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }


    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
