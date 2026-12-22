// Tells the sound engine it's in our player, which it waits for before it makes a sound (WebFrames::player in
// common/web_frames.h, which has the same bytes): a frame of type 67, then the code.
export const playerFrame = new Uint8Array([67, 0, 0, 0, 83, 66, 118, 225, 124, 214, 117, 230, 87, 92, 27, 211, 249, 206, 95, 66])
