// Runs one plug-in's demo: its module.wasm in an AudioWorklet (clap-host-worklet.js, from the kit's test host), its
// editor in an iframe, and the notes, volume and messages between them. ?plugin=<id> picks the folder.

const pluginId = new URLSearchParams(location.search).get("plugin")?.replace(/[^a-z0-9-]/g, "") || "sightlines"
const folder = `plugins/${pluginId}`
const element = id => document.getElementById(id)
const editor = element("editor")

let context = null
let host = null
let output = null
let size = {width: 0, height: 0}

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

function fitWindow() {
    const stage = element("stage")
    const availableWidth = stage.clientWidth - 40
    const availableHeight = window.innerHeight - document.querySelector("header").offsetHeight - document.querySelector("footer").offsetHeight
    // nb: Never larger than the editor's own size, where it is sharpest, and never too small to use.
    const scale = Math.min(1, availableWidth / size.width, Math.max(0.5, availableHeight / size.height))
    editor.style.width = `${size.width}px`
    editor.style.height = `${size.height}px`
    editor.style.transform = `scale(${scale})`
    element("window").style.width = `${size.width * scale}px`
    element("window").style.height = `${size.height * scale}px`
}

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
    const kind = message[0] & 0xf0
    if (kind === 0x90 || kind === 0x80) editor.contentWindow?.postMessage({showNote: message}, "*")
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
    if (repeat || modified || !host) return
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

// --- Sound -----------------------------------------------------------------

function updateVolume() {
    if (!output) return
    const volume = element("mute").getAttribute("aria-pressed") === "true" ? 0 : Number(element("volume").value) ** 2
    output.gain.setTargetAtTime(volume, context.currentTime, 0.015)
}

function handleHost(message) {
    switch (message.type) {
        case "loaded":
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
            element("start").hidden = true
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

    // nb: Made during the click, or the browser keeps it silent.
    context = new AudioContext({latencyHint: "interactive"})
    await Promise.all([context.resume(), context.audioWorklet.addModule("clap-host-worklet.js")])
    host = new AudioWorkletNode(context, "clap-host", {numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2]})
    host.port.onmessage = event => handleHost(event.data)
    host.onprocessorerror = () => fail(new Error("The sound engine stopped."))
    output = new GainNode(context, {gain: 0})
    host.connect(output).connect(context.destination)
    updateVolume()

    const bytes = await moduleBytes
    host.port.postMessage({type: "load", bytes}, [bytes])
    connectMidi()
}

async function fetchOk(url) {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url} could not be loaded (${response.status}).`)
    return response
}

// --- Start -----------------------------------------------------------------

// nb: On a product page the store shows the name, the price and the buy button around the demo, so the page leaves
// its own out.
document.body.classList.toggle("embedded", window.self !== window.top)

const moduleBytes = fetchOk(`${folder}/module.wasm`).then(response => response.arrayBuffer())
moduleBytes.catch(fail)

element("start").addEventListener("click", () => start().catch(fail))
element("stop").addEventListener("click", stopNotes)
element("volume").addEventListener("input", updateVolume)
element("mute").addEventListener("click", event => {
    event.target.setAttribute("aria-pressed", String(event.target.getAttribute("aria-pressed") !== "true"))
    updateVolume()
})
window.addEventListener("resize", fitWindow)
window.addEventListener("blur", releaseKeys)
for (const type of ["keydown", "keyup"])
    window.addEventListener(type, event => {
        if (event.target instanceof HTMLInputElement) return
        handleKey({down: type === "keydown", key: event.key, code: event.code, repeat: event.repeat,
            modified: event.metaKey || event.ctrlKey || event.altKey})
    })
window.addEventListener("message", event => {
    if (event.source !== editor.contentWindow) return
    if (event.data instanceof ArrayBuffer) host?.port.postMessage({type: "receive", bytes: event.data}, [event.data])
    else if (event.data?.demo) handleEditor(event.data.demo)
})

try {
    const demo = await (await fetchOk(`${folder}/demo.json`)).json()
    document.title = `${demo.name} web demo`
    element("name").textContent = demo.name
    element("tagline").textContent = demo.tagline
    for (const [name, color] of Object.entries(demo.colors ?? {})) document.documentElement.style.setProperty(`--${name}`, color)
    if (demo.buyUrl) element("buy").href = demo.buyUrl
    else element("buy").hidden = true
    setWindowSize(demo.width, demo.height)
} catch (error) {
    fail(error)
}
