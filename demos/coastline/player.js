// Runs one plug-in's demo: its module.wasm in an AudioWorklet (clap-host-worklet.js, from the kit's test host), its
// editor in an iframe, and the notes, sound, transport and messages between them. demo.json says what it is:
// "type" is "instrument" or "effect", and "transport" whether it needs a play button and a tempo. "tempo" is the one it
// starts at, 120 if it has none.

import { playerFrame } from "./player-code.js"

const pluginId = new URLSearchParams(location.search).get("plugin")?.replace(/[^a-z0-9-]/g, "") || document.body.dataset.plugin
const folder = `plugins/${pluginId}`
const element = id => document.getElementById(id)
const editor = element("editor")

let context = null
let host = null
let output = null
let size = {width: 0, height: 0}
let demo = null
let editorReady = false
// On a product page the demo sits in the store's iframe, and the page gives it the volume, the room and full screen.
const embedded = window.self !== window.top
const maxScale = 2
let pageVolume = 0.8
// nb: Only Chromium browsers zoom an iframe's page, so that the editor draws at the larger size and stays sharp. Safari
// (every iPhone and iPad browser) and Firefox zoom only its box, so there it's scaled with a transform.
const zoomScalesEditor = "userAgentData" in navigator
let pageViewportHeight = 0
let fullscreen = false

// --- Page ------------------------------------------------------------------

function notice(text) { element("notice").textContent = text }

function fail(error) {
    console.error(error)
    element("start").hidden = false
    element("start").disabled = true
    element("progress").hidden = true
    element("startLabel").textContent = "The demo could not start"
    notice(String(error?.message ?? error).split("\n")[0])
}

// nb: The editor is scaled with zoom, not a transform, so that it draws at the larger size and stays sharp.
function fitWindow() {
    const stage = element("stage")
    const stageStyle = getComputedStyle(stage)
    const tipsBeside = stageStyle.flexDirection === "row" && !element("tips").hidden ? element("tips").offsetWidth + 32 : 0
    const frameStyle = getComputedStyle(element("frame"))
    const framePadding = parseFloat(frameStyle.paddingLeft) + parseFloat(frameStyle.paddingRight)
    const availableWidth = stage.clientWidth - parseFloat(stageStyle.paddingLeft) - parseFloat(stageStyle.paddingRight) - tipsBeside - framePadding
    const chrome = document.querySelector("header").offsetHeight + document.querySelector("footer").offsetHeight + framePadding
    let scale
    if (!embedded) {
        // nb: Never larger than the editor's own size, and never too small to use.
        scale = Math.min(1, availableWidth / size.width, Math.max(0.5, (window.innerHeight - chrome) / size.height))
    } else if (fullscreen) {
        scale = Math.min(maxScale, availableWidth / size.width, (window.innerHeight - chrome - 48) / size.height)
    } else {
        // nb: As wide as the page's band, up to twice its own size, and no taller than the visitor's screen unless
        // that would make it smaller than its own size.
        const heightScale = pageViewportHeight > 0 ? (pageViewportHeight - chrome - 120) / size.height : maxScale
        scale = Math.min(maxScale, availableWidth / size.width, Math.max(1, heightScale))
    }
    editor.style.width = `${size.width}px`
    editor.style.height = `${size.height}px`
    editor.style.zoom = zoomScalesEditor ? String(scale) : ""
    editor.style.transform = zoomScalesEditor ? "" : `scale(${scale})`
    element("window").style.width = `${size.width * scale}px`
    element("window").style.height = `${size.height * scale}px`
    reportHeight()
}

// --- Product page: the store's page around the demo ----------------------------

function toPage(message) {
    if (embedded) window.parent.postMessage({aasDemo: message}, "*")
}

// The page sizes its iframe to fit, except in full screen, where the demo has the whole screen.
function reportHeight() {
    if (!fullscreen) toPage({height: Math.ceil(document.body.getBoundingClientRect().height)})
}

function fromPage(message) {
    if (typeof message.volume === "number") {
        pageVolume = Math.min(1, Math.max(0, message.volume))
        updateVolume()
    }
    if (typeof message.viewportHeight === "number") pageViewportHeight = message.viewportHeight
    if (Array.isArray(message.glow) && message.glow.length === 3 && message.glow.every(color => /^#[0-9a-f]{6}$/i.test(color))) {
        // nb: The product's glow, as the store draws it behind product art (snippets/aas-glow.liquid in the theme).
        const [first, second, third] = message.glow
        element("frame").style.background = `radial-gradient(ellipse 60% 55% at 18% 28%, ${first}cc, transparent 70%), ` +
            `radial-gradient(ellipse 55% 50% at 85% 22%, ${second}cc, transparent 70%), ` +
            `radial-gradient(ellipse 70% 60% at 50% 85%, ${third}a6, transparent 75%), #f1ebe0`
        element("frame").classList.add("glow")
    }
    if (typeof message.fullscreen === "boolean") {
        fullscreen = message.fullscreen
        document.documentElement.classList.toggle("fullscreen", fullscreen)
        element("fullscreen").textContent = fullscreen ? "Exit full screen" : "Full screen"
    }
    if (size.width > 0) fitWindow()
}

function showTips(tips) {
    element("tips").hidden = tips.length === 0
    element("tipList").replaceChildren(...tips.map(tip => {
        const item = document.createElement("li")
        const title = document.createElement("strong")
        title.textContent = tip.title
        item.append(title, tip.text)
        return item
    }))
}

// The editor's copy of the plug-in gets what the sound engine gets, to show it.
function toEditor(message) {
    if (editorReady) editor.contentWindow?.postMessage(message, "*")
}

function setPressed(button, pressed) { button.setAttribute("aria-pressed", String(pressed)) }

function isPressed(button) { return button.getAttribute("aria-pressed") === "true" }

function setWindowSize(width, height) {
    size = {width, height}
    fitWindow()
}

// --- Notes -----------------------------------------------------------------

const computerKeys = "awsedftgyhujk"
const heldKeys = new Map()
let octave = 4

function sendMidi(message) {
    host?.port.postMessage({type: "midi", data: message})
    toEditor({midi: message})
}

function handleKey({down, key, code, repeat, modified}) {
    const name = key.toLowerCase()
    // nb: A Mac browser doesn't say when keys go up while Cmd is down.
    if (name === "meta") releaseKeys()
    // nb: Held keys go by code, since Option or Shift pressed meanwhile changes the character that goes up.
    if (!down) {
        if (heldKeys.has(code)) sendMidi([0x80, heldKeys.get(code), 0])
        heldKeys.delete(code)
        return
    }
    if (repeat || modified || !host || demo.type === "effect") return
    if (name === "z") octave = Math.max(0, octave - 1)
    if (name === "x") octave = Math.min(8, octave + 1)
    const index = computerKeys.indexOf(name)
    if (name.length !== 1 || index < 0 || heldKeys.has(code)) return
    const note = 12 * (octave + 1) + index
    if (note > 127) return
    heldKeys.set(code, note)
    sendMidi([0x90, note, 100])
}

// Keys are released when the window they were pressed in loses the focus: it won't hear them go up.
function releaseKeys() {
    for (const note of heldKeys.values()) sendMidi([0x80, note, 0])
    heldKeys.clear()
}

function stopNotes() {
    releaseKeys()
    for (let channel = 0; channel < 16; channel++) sendMidi([0xb0 | channel, 120, 0])
}

async function connectMidi() {
    // nb: Safari has no Web MIDI.
    if (!navigator.requestMIDIAccess) return
    try {
        const access = await navigator.requestMIDIAccess()
        const listen = () => {
            for (const input of access.inputs.values())
                input.onmidimessage = ({data}) => {
                    if (data[0] < 0xf0) sendMidi([data[0], data[1] ?? 0, data[2] ?? 0])
                }
        }
        listen()
        access.onstatechange = listen
    } catch {
        // The visitor said no: the other ways to play remain.
    }
}

// --- Source: what an effect processes --------------------------------------
// The demo loops are in demo.json, the first being the one the demo opens with, and the visitor can add a file.

const maxSourceSeconds = 120
let sourceInput = null
let sound = null
let player = null
let startedAt = 0
let resumeAt = 0
let sourceLoading = null
// nb: The source fades in and out, so playing, pausing and changing it never clicks. A fade-out has a node of its own,
// so it starts from wherever a fade-in got to. Each is set a little ahead, since the page's currentTime can lag what the
// browser is playing (Firefox): a fade set for a moment already played would start partway, with a jump.
const fadeInSeconds = 0.025
const fadeOutSeconds = 0.15
const aheadSeconds = 0.06
let playerFadeOut = null

function fillSources() {
    const options = (demo.loops ?? []).map((loop, index) => new Option(`Demo loop: ${loop.name}`, `loop:${index}`))
    if (options.length === 0) {
        options.push(new Option("No demo loops yet", "", true, true))
        options[0].disabled = true
    }
    element("source").replaceChildren(...options, new Option("Your own file…", "pick"))
}

async function loadSource(bytes, loop = {}) {
    const decoded = await context.decodeAudioData(bytes)
    const channelCount = Math.min(2, decoded.numberOfChannels)
    // nb: A demo loop made by scripts/make_loop.py plays from the middle of its file, so it goes round without a gap:
    // the encoder's silence at either end never plays.
    const start = Math.round((loop.loopStart ?? 0) * decoded.sampleRate)
    const length = loop.loopSeconds ? Math.round(loop.loopSeconds * decoded.sampleRate) : decoded.length - start
    const frames = Math.min(length, decoded.length - start, maxSourceSeconds * decoded.sampleRate)
    pauseSource()
    resumeAt = 0
    sound = new AudioBuffer({numberOfChannels: channelCount, length: frames, sampleRate: decoded.sampleRate})
    const channels = []
    for (let channel = 0; channel < channelCount; channel++) {
        channels.push(decoded.getChannelData(channel).slice(start, start + frames))
        sound.copyToChannel(channels[channel], channel)
    }
    toEditor({sound: {rate: sound.sampleRate, channels}})
}

function playSource() {
    if (!sound || player) return
    player = new AudioBufferSourceNode(context, {buffer: sound, loop: true})
    const fadeIn = new GainNode(context, {gain: 0})
    playerFadeOut = new GainNode(context)
    player.connect(fadeIn).connect(playerFadeOut).connect(sourceInput)
    const at = context.currentTime + aheadSeconds
    fadeIn.gain.setValueAtTime(0, at)
    fadeIn.gain.linearRampToValueAtTime(1, at + fadeInSeconds)
    player.start(at, resumeAt)
    startedAt = at - resumeAt
    setPressed(element("play"), true)
    toEditor({play: {playing: true, seconds: resumeAt}})
    showMeter()
}

function pauseSource() {
    if (!player) return
    const fadeOut = playerFadeOut
    const at = context.currentTime + aheadSeconds
    fadeOut.gain.setValueAtTime(1, at)
    fadeOut.gain.linearRampToValueAtTime(0, at + fadeOutSeconds)
    player.onended = () => fadeOut.disconnect()
    player.stop(at + fadeOutSeconds)
    player = null
    playerFadeOut = null
    resumeAt = (at - startedAt) % sound.duration
    setPressed(element("play"), false)
    toEditor({play: {playing: false, seconds: resumeAt}})
}

async function chooseSource() {
    const choice = element("source").value
    if (choice === "pick") return element("sourceFile").click()
    if (!choice.startsWith("loop:")) return
    const wasPlaying = player !== null
    const loop = demo.loops[Number(choice.slice(5))]
    sourceLoading = fetchOk(`${folder}/loops/${loop.file}`).then(response => response.arrayBuffer()).then(bytes => loadSource(bytes, loop))
    try {
        await sourceLoading
    } finally {
        sourceLoading = null
    }
    if (wasPlaying) playSource()
}

async function useOwnFile(file) {
    try {
        await loadSource(await file.arrayBuffer())
    } catch {
        return notice(`${file.name} could not be read as a sound file.`)
    }
    notice("")
    element("source").querySelector("[value=own]")?.remove()
    element("source").add(new Option(file.name, "own", true, true), element("source").options[element("source").length - 1])
    playSource()
}

function showMeter() {
    const bars = [...element("meter").children]
    const spectrum = new Uint8Array(sourceInput.frequencyBinCount)
    const draw = () => {
        sourceInput.getByteFrequencyData(spectrum)
        // nb: A bar for each two octaves or so, from 60 Hz up.
        bars.forEach((bar, index) => {
            const low = Math.max(1, Math.round(60 * 5 ** index / context.sampleRate * sourceInput.fftSize))
            const high = Math.max(low + 1, Math.round(60 * 5 ** (index + 1) / context.sampleRate * sourceInput.fftSize))
            bar.style.transform = `scaleY(${player ? Math.max(0.08, Math.max(...spectrum.subarray(low, high)) / 255) : 0.08})`
        })
        if (player) requestAnimationFrame(draw)
    }
    draw()
}

// --- Transport: for a sequencer, which plays along with a host ---------------

function sendTransport() {
    const bpm = Math.min(240, Math.max(40, Number(element("tempo").value) || 120))
    const transport = {playing: isPressed(element("transport")), bpm}
    host?.port.postMessage({type: "transport", ...transport})
    toEditor({transport})
}

// --- Sound -----------------------------------------------------------------

function updateVolume() {
    if (!output) return
    // nb: On a product page its volume slider sets this, the same way it sets the page's recordings.
    const volume = embedded ? pageVolume : isPressed(element("mute")) ? 0 : Number(element("volume").value) ** 2
    output.gain.setTargetAtTime(volume, context.currentTime, 0.015)
}

function handleHost(message) {
    switch (message.type) {
        case "loaded":
            host.port.postMessage({type: "receive", bytes: playerFrame.slice().buffer})
            host.port.postMessage({type: "openGui"})
            break
        case "gui":
            setWindowSize(message.width, message.height)
            editor.src = `${folder}${message.uri}`
            break
        case "resize":
            setWindowSize(message.width, message.height)
            break
        case "send":
            editor.contentWindow?.postMessage(message.bytes, "*", [message.bytes])
            break
        case "error":
            fail(new Error(message.message))
            break
    }
}

function handleEditor(message) {
    switch (message.type) {
        case "progress":
            if (message.phase === "module" && message.total > 0) element("progress").value = message.loaded / message.total
            break
        case "ready":
            editorReady = true
            element("start").hidden = true
            element("play").disabled = false
            element("transport").disabled = false
            sendTransport()
            showSoundButton()
            // nb: On a product page the visitor has already asked for the demo, so the first loop plays at once.
            if (demo.loops?.length > 0) chooseSource().then(() => { if (embedded) playSource() }).catch(error => notice(error.message))
            editor.focus()
            break
        case "key": handleKey(message); break
        case "blur": releaseKeys(); break
        case "notice": notice(message.message); break
        case "error": fail(new Error(message.message)); break
    }
}

async function start() {
    element("start").disabled = true
    element("startLabel").textContent = "Loading"
    element("progress").hidden = false
    if (!window.AudioWorkletNode || !window.OffscreenCanvas) throw new Error("This browser is too old for the demo. Try a current Chrome, Firefox or Safari.")

    // nb: Made during the click, or the browser keeps it silent. On a product page it starts without one here, the page's
    // own Start button having been the click; a browser that still holds the sound back gets a "Turn on the sound" button.
    // nb: iOS mutes web audio while the phone is on silent, unless the page plays like a media player.
    if (navigator.audioSession) navigator.audioSession.type = "playback"
    context = new AudioContext({latencyHint: "interactive"})
    context.onstatechange = showSoundButton
    context.resume().catch(() => {})
    await context.audioWorklet.addModule("clap-host-worklet.js")
    host = new AudioWorkletNode(context, "clap-host", {numberOfInputs: demo.type === "effect" ? 1 : 0, numberOfOutputs: 1, outputChannelCount: [2]})
    host.port.onmessage = event => handleHost(event.data)
    host.onprocessorerror = () => fail(new Error("The sound engine stopped."))
    output = new GainNode(context, {gain: 0})
    host.connect(output).connect(context.destination)
    updateVolume()
    if (demo.type === "effect") {
        sourceInput = new AnalyserNode(context, {fftSize: 1024})
        sourceInput.connect(host)
    }

    const bytes = await moduleBytes
    host.port.postMessage({type: "load", bytes}, [bytes])
    connectMidi()
}

function showSoundButton() {
    if (!editorReady) return
    const held = context.state !== "running"
    element("start").hidden = !held
    if (!held) return
    element("start").disabled = false
    element("progress").hidden = true
    element("startLabel").textContent = "Turn on the sound"
}

async function fetchOk(url) {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url} could not be loaded (${response.status}).`)
    return response
}

// --- Start -----------------------------------------------------------------

// nb: On a product page the store shows the name, the price and the buy button around the demo, so the page leaves
// its own out.
document.documentElement.classList.toggle("embedded", embedded)
element("fullscreen").hidden = !embedded
if (embedded) new ResizeObserver(reportHeight).observe(document.body)

const moduleBytes = fetchOk(`${folder}/module.wasm`).then(response => response.arrayBuffer())
moduleBytes.catch(fail)

element("start").addEventListener("click", () => context ? context.resume().catch(() => {}) : start().catch(fail))
element("fullscreen").addEventListener("click", () => toPage({fullscreen: !fullscreen}))
element("stop").addEventListener("click", stopNotes)
element("volume").addEventListener("input", updateVolume)
element("mute").addEventListener("click", event => {
    setPressed(event.target, !isPressed(event.target))
    updateVolume()
})
element("source").addEventListener("change", () => chooseSource().catch(error => notice(error.message)))
element("sourceFile").addEventListener("change", event => {
    if (event.target.files.length > 0) useOwnFile(event.target.files[0])
    event.target.value = ""
})
element("play").addEventListener("click", () => {
    if (player) pauseSource()
    else if (sound) playSource()
    // nb: The demo loop is still downloading: play it once it's in, rather than asking for a file.
    else if (sourceLoading) sourceLoading.then(playSource, error => notice(error.message))
    else element("sourceFile").click()
})
element("transport").addEventListener("click", () => {
    setPressed(element("transport"), !isPressed(element("transport")))
    sendTransport()
})
element("tempo").addEventListener("input", sendTransport)
window.addEventListener("resize", fitWindow)
window.addEventListener("blur", releaseKeys)
for (const type of ["keydown", "keyup"])
    window.addEventListener(type, event => {
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return
        handleKey({down: type === "keydown", key: event.key, code: event.code, repeat: event.repeat,
            modified: event.metaKey || event.ctrlKey || event.altKey})
    })
window.addEventListener("message", event => {
    if (embedded && event.source === window.parent && event.data?.aasPage) return fromPage(event.data.aasPage)
    if (event.source !== editor.contentWindow) return
    if (event.data instanceof ArrayBuffer) host?.port.postMessage({type: "receive", bytes: event.data}, [event.data])
    else if (event.data?.demo) handleEditor(event.data.demo)
})

try {
    demo = await (await fetchOk(`${folder}/demo.json`)).json()
    document.title = `${demo.name} web demo`
    element("name").textContent = demo.name
    element("hint").textContent = demo.hint
    element("sourceControls").hidden = demo.type !== "effect"
    element("transportControls").hidden = !demo.transport
    if (demo.tempo) element("tempo").value = demo.tempo
    element("stop").hidden = demo.type === "effect"
    element("keysHint").hidden = demo.type !== "instrument" || Boolean(demo.transport)
    showTips(demo.tips ?? [])
    if (demo.type === "effect") fillSources()
    for (const [name, color] of Object.entries(demo.colors ?? {})) document.documentElement.style.setProperty(`--${name}`, color)
    if (demo.buyUrl) element("buy").href = demo.buyUrl
    else element("buy").hidden = true
    setWindowSize(demo.width, demo.height)
    if (embedded) start().catch(fail)
} catch (error) {
    fail(error)
}
