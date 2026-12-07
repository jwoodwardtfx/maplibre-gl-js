import packageJSON from '../../package.json' with {type: 'json'};
import {type AddProtocolAction, config} from './config.ts';
import {createTrustedScriptURL} from './trusted_types.ts';

import type {default as MaplibreWorker} from '../source/worker.ts';
import type {WorkerSourceConstructor} from '../source/worker_source.ts';
import type {GetResourceResponse, RequestParameters} from './ajax.ts';
import type {ProjectionHandler} from '../source/projection_handler_worker.ts';

export interface WorkerGlobalScopeInterface {
    registerWorkerSource: (sourceName: string, sourceConstructor: WorkerSourceConstructor) => void;
    registerRTLTextPlugin: (_: any) => void;
    addProtocol: (customProtocol: string, loadFn: AddProtocolAction) => void;
    removeProtocol: (customProtocol: string) => void;
    makeRequest: (request: RequestParameters, abortController: AbortController) => Promise<GetResourceResponse<any>>;
    /**
     * @experimental
     * Sets the workers' `ProjectionHandler`, for GeoJSON sources on a map in a registered projection; `null` removes it.
     */
    setProjectionHandler: (handler: ProjectionHandler | null) => void;
    worker: MaplibreWorker;
}

function isCrossOrigin(url: string): boolean {
    if (!url) return false;
    const loc = (globalThis as any).location;
    if (!loc) return false;
    try {
        return new URL(url, loc.href).origin !== loc.origin;
    } catch {
        return false;
    }
}

/**
 * The URL of the worker bundle next to this module, carrying the package version as a `v` query
 * parameter so that a browser does not serve a worker cached from an older release.
 */
function defaultWorkerUrl(): string {
    const moduleUrl = import.meta.url;
    if (!/^https?:/.test(moduleUrl)) return '';
    const workerName = moduleUrl.endsWith('-dev.mjs')
        ? 'maplibre-gl-worker-dev.mjs'
        : 'maplibre-gl-worker.mjs';
    const url = new URL(`./${workerName}`, moduleUrl);
    url.searchParams.set('v', packageJSON.version);
    return url.href;
}

function isClassicWorkerUrl(url: string): boolean {
    return url.endsWith('.cjs') || url.split(/[?#]/)[0].endsWith('.cjs');
}

function createWorker(url: string, asModule: boolean): Worker {
    const scriptURL = createTrustedScriptURL(url);
    if (asModule) {
        try {
            return new Worker(scriptURL, {type: 'module'});
        } catch (e) {
            console.warn('Module worker not supported, falling back to classic worker', e);
        }
    }
    return new Worker(scriptURL);
}

async function fetchWorkerCode(url: string): Promise<string> {
    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`Failed to fetch worker script (${response.status}): ${url}`);
    }
    return response.text();
}

async function fetchAsBlobUrl(url: string): Promise<string> {
    const blob = new Blob([await fetchWorkerCode(url)], {type: 'text/javascript'});
    return URL.createObjectURL(blob);
}

function hasOpaqueOrigin(): boolean {
    return globalThis.origin === 'null';
}

/**
 * On a page with an opaque origin, Chrome doesn't start a module worker from a `blob:` URL, https://issues.chromium.org/issues/40067939
 */
async function fetchAsDataUrl(url: string): Promise<string> {
    return `data:text/javascript;charset=utf-8,${encodeURIComponent(await fetchWorkerCode(url))}`;
}

/**
 * Whether a worker URL is served from a file-like scheme (file:// or GeckoView's resource://),
 * directly or relative to a document that was itself loaded from one.
 */
function isFileSchemeUrl(url: string): boolean {
    const scheme = /^(file|resource):/;
    const loc = (globalThis as any).location;
    return scheme.test(url) || (!!loc && scheme.test(loc.href) && !/^\w+:/.test(url));
}

/**
 * Reads a worker script from a file:// or resource:// URL and returns a Blob URL that runs it as a
 * classic worker.
 *
 * A browser will not start a worker from a script URL on those schemes (GeckoView on Android fires
 * `error` on the worker, Chromium treats the origin as opaque), and `fetch` rejects them too, but
 * XHR can read them; it reports status 0 for a successful read on a non-http scheme.
 *
 * The worker bundle is a module only by virtue of a trailing `export {... as default}` that the
 * worker itself never uses. With that statement removed the bundle is self-contained and runs
 * unchanged as a classic script.
 */
async function xhrAsBlobUrl(url: string): Promise<string> {
    const code = await new Promise<string>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', url, true);
        xhr.responseType = 'text';
        xhr.onload = () => {
            if (xhr.status === 0 || (xhr.status >= 200 && xhr.status < 300)) {
                resolve(xhr.response);
            } else {
                reject(new Error(`Failed to load worker script (${xhr.status}): ${url}`));
            }
        };
        xhr.onerror = () => reject(new Error(`Failed to load worker script: ${url}`));
        xhr.send();
    });
    const classicCode = code.replace(/\bexport\s*\{[^}]*\}\s*;?(?=\s*(\/\/# sourceMappingURL=\S*\s*)?$)/, '');
    const blob = new Blob([classicCode], {type: 'text/javascript'});
    return URL.createObjectURL(blob);
}

function importAsBlobUrl(url: string): string {
    const blob = new Blob([`import ${JSON.stringify(new URL(url, import.meta.url).href)}`], {type: 'text/javascript'});
    return URL.createObjectURL(blob);
}

export async function workerFactory(): Promise<Worker> {
    const url = config.WORKER_URL || defaultWorkerUrl();
    const asModule = !isClassicWorkerUrl(url);

    if (url && isFileSchemeUrl(url)) {
        const blobUrl = await xhrAsBlobUrl(url);
        try {
            return createWorker(blobUrl, false);
        } finally {
            URL.revokeObjectURL(blobUrl);
        }
    }

    if (asModule && hasOpaqueOrigin()) {
        return createWorker(await fetchAsDataUrl(url), asModule);
    }

    if (!isCrossOrigin(url)) {
        return createWorker(url, asModule);
    }

    if (asModule) {
        const blobUrl = importAsBlobUrl(url);
        try {
            return createWorker(blobUrl, asModule);
        } finally {
            URL.revokeObjectURL(blobUrl);
        }
    }

    const blobUrl = await fetchAsBlobUrl(url);
    try {
        return createWorker(blobUrl, asModule);
    } finally {
        URL.revokeObjectURL(blobUrl);
    }
}
