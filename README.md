# StageTrellis (web version)

ATEM Mini Pro switcher, clickable multiview, audio faders, pop-out windows, saved layouts and a full settings system.
It is a small program that runs on one computer and opens in your browser (Chrome or Edge recommended).
PTZ camera control is stage 2 (the panel is a placeholder).

## Start it - the easy way

1. Install Node.js (version 18 or newer) from nodejs.org. Choose the one marked LTS.
2. Put the `stagetrellis` folder somewhere outside OneDrive, for example `C:\Users\<you>\stagetrellis`.
3. Double-click **Start StageTrellis.bat** (Windows) or **Start StageTrellis.command** (Mac).
4. The first time, it downloads one small package (about a minute). Then your browser opens StageTrellis. If it doesn't, open http://localhost:3000.
5. Keep the black window open while you use it. Closing it stops StageTrellis.

If Node.js is missing, the launcher opens the download page and tells you what to do.

Windows may show a blue "Windows protected your PC" box the first time. Choose **More info**, then **Run anyway**.
On a Mac, if it says the file can't be opened, right-click it, choose **Open**, then **Open** again. If the Mac says it can't run the file at all, open Terminal once, type `chmod +x ` (with a space), drag the file into the window, and press Enter.

Tip: right-click the `.bat` file and choose **Send to > Desktop (create shortcut)** for a one-click icon on the desktop.

## Start it - by typing commands (if the launcher doesn't work)

Open the folder in File Explorer, click the address bar at the top, type `cmd`, and press Enter. Then run `npm install` (first time only) and `npm start`.
On a Mac: open Terminal, type `cd ` (with a space), drag the folder into the window, press Enter, then run the same two commands.

## First-time setup

1. **Network.** Connect the ATEM Mini Pro to the same network as this computer with an Ethernet cable. Blackmagic's free ATEM Setup program shows or changes its IP address. The factory address is 192.168.10.240.
2. **Settings > Connection.** Enter the IP address. The status chip at the top turns green when connected.
3. **Multiview.** Plug a USB HDMI capture card into this computer and connect the Mini Pro's HDMI out to it. In Settings > Multiview choose the capture device, then match the resolution and frame rate to the card. Your browser will ask for camera access the first time. Choose Allow.
4. **Check the Program/Preview side once.** Settings > Multiview > "Program window position" must match what your ATEM actually shows, or clicks on the multiview land on the wrong tiles.
5. **Second monitor.** Click Pop out on any panel and choose the monitor. In Chrome or Edge the browser asks once to allow "window management", which lets it place the window on that monitor. Allow pop-ups for this page if asked. Use the Full screen button inside the new window to fill that monitor. Save the arrangement under Settings > Layouts.

6. **Cameras (optional).** Settings > Cameras > "Add detected cameras" adds every webcam and USB camera the computer can see (the multiview capture card is left out). For each camera you can link an ATEM input (so the picture shows red/green on-air outlines and Preview / Program buttons) and choose its motor control:
   - **USB camera with built-in pan/tilt/zoom** - Chrome or Edge, cameras that support it.
   - **Network PTZ (VISCA over IP)** - enter the camera's IP address. "Sony / most brands" uses port 52381; "PTZOptics style" uses port 1259. Both are sent from the StageTrellis program to the camera, so the camera must be reachable from this computer.

7. **Multiview from your cameras (optional).** In Settings > Multiview set "Multiview source" to "Build it from my cameras", pick 1-8 input boxes, then choose which camera goes in each box. Box 1 is ATEM input 1, and so on. The Program and Preview windows show the camera linked to whatever the ATEM currently has on Program and Preview. Empty boxes stay black and say "No camera assigned". Boxes only switch inputs your ATEM really has (Mini Pro: 4 HDMI inputs, Mini Extreme: 8).

   In this mode a **virtual switcher** appears in the Switcher panel and works with no ATEM at all: click a box or a bus button, then Cut or Auto. Mix, Dip, Wipe and Push (DVE) transitions are drawn live in the Program window, and the length can be changed. Keys, macros and audio need a real ATEM, so those panels are hidden in this mode. Pop-out windows stay in sync with each other.

## Multiview in ATEM mode

The capture card's picture is cut into separate boxes (Program, Preview and the four inputs), so it looks and behaves like the cameras-mode multiview: rounded boxes, tally outlines, click an input to switch. With no ATEM connected, the capture device is not opened at all and the Multiview panel says "No ATEM connected" instead, so nothing (not even a webcam picked as the capture device) is shown. The boxes assume the standard Mini Pro layout: Program and Preview across the top, four inputs along the bottom.

## Transition duration

Type any duration in milliseconds (0 to 20000, like OBS) or use a quick preset (250 ms, 500 ms, 1 s, 2 s). Zero makes Auto act as a Cut. A real ATEM works in whole frames, so the value is rounded to the nearest frame (the app tells you the exact time). The ATEM's maximum is 250 frames.

## Stills

Settings > Stills: upload up to 8 pictures (JPEG or PNG; large ones are shrunk to 1920x1080) and choose which one the STILL button shows. The STILL button sits next to the inputs in the Switcher in both modes.
- Virtual switcher: the picture is shown directly, and it works with all transitions.
- ATEM: STILL selects the ATEM's Media Player 1. "Send to ATEM" in Settings > Stills tries to load the chosen picture into the ATEM's media pool (slot 1). The upload code is written against the ATEM library's real still-upload call but has not been tried on a real ATEM; if it fails, the error is shown, and you can load the still with ATEM Software Control instead.

## No ATEM found?

In ATEM mode, if nothing answers, the top bar says "No ATEM found - waiting..." and the Switcher panel explains what to check. StageTrellis retries every few seconds and connects by itself when an ATEM appears. You can still choose a transition style and length meanwhile; they are sent to the ATEM when it connects.

## Camera control

- Drag the joystick knob anywhere in the circle. A small push moves slowly, a full push moves fast, and the knob springs back to stop. Arrow keys also work when the joystick is selected (hold Shift for full speed).
- Hold Zoom in / Zoom out. Home returns the camera to centre.
- Speed, joystick feel (linear / gentle / precise), dead zone and inverted tilt are in Settings > Camera control.
- Presets: click a number to go there. Edit presets > name it > Save position. Network cameras store the position in the camera itself (slots 1-8). USB camera presets are stored in this browser.

## Controls

- Click a multiview input: sends it to Preview (or straight to Program, set in Settings > Switcher).
- Keys: 1-9 = Preview, Shift+1-9 = Program, Space = Cut, Enter = Auto.
- Audio faders: double-click to return to 0 dB. Mute toggles the channel off and on.
- Every settings category has "Reset this category". The footer has "Reset all settings". Saved layouts are kept in your browser and are never deleted by a reset.

## A second operator or tablet

Start with `npm run start:lan` instead. The window prints an address like `http://192.168.1.20:3000` that other devices on the same network can open. Anyone on that network can then control the ATEM, so only use this on a network you trust. The multiview video only works on the computer that has the capture card, because browsers only allow camera access on localhost.

## Security


- By default StageTrellis only listens on this computer. It refuses requests from other websites and from other programs on this machine, can't be shown inside another site, and only loads its own files.
- In LAN mode (`npm run start:lan`) other devices must open the private link printed in the window. It contains a key and changes each time you start. Anyone with that link can control your switcher, so share it carefully and only use LAN mode on a network you trust.
- Keep Node.js up to date and install only from the official registry. Run `npm audit` now and then.

## If something goes wrong

- "Port 3000 is already in use": StageTrellis is probably already running in another window. Close that one, or run `set PORT=3100` and then `npm start`.
- Red banner "Lost connection": the black window was closed. Start it again; the page reconnects by itself.
- Multiview says it could not open the capture device: another app may be using the card, or choose it again in Settings > Multiview.

## Tested and not tested

- Tested here: settings, command handling, server security, VISCA command bytes (over a real local UDP socket), and automated runs of the real interface in Chromium against a simulated ATEM, fake webcams and a simulated pan/tilt/zoom camera: switching, audio faders, keys, settings, resets, pop-outs, the camera wall, 2D joystick, zoom, presets and camera setup. `npm test` runs the unit tests.
- Not tested here: a real ATEM, a real capture card, a real USB PTZ camera, a real VISCA network camera, and placing windows on a real second monitor. Expect small fixes after the first run on your hardware. Camera models differ: some ignore speeds, or number presets differently.
- The multiview shows what the ATEM draws. The app only overlays click areas and tally outlines on top. The layout assumed is the standard Mini Pro one: Program and Preview in the top half, the four inputs in the bottom half.
- Audio faders show and set mixer gain only. Live level meters are not included yet.
- The transition styles offered are Mix, Dip, Wipe and DVE. Whether wipe and DVE work depends on your ATEM firmware.
- Quality limits: webcam previews are capped by the Performance preset (Balanced 1080p30, Efficient 720p30, Maximum = what you choose). USB 2.0 cameras and capture cards often cannot do 1080p60. Each camera shown on screen uses CPU and USB bandwidth, so many cameras at once is the first thing to lower.


## Agreement, Quit and Factory reset (0.7)

- **Agreement:** the first time you open StageTrellis in a browser it shows the Terms of Use & Beta Disclaimer. The app does not load until you tick the box and press I Agree. The acceptance (version and time) is stored only in that browser.
- **Quit:** the Quit button in the top bar (or Settings > System) saves your settings and closes the program.
- **Factory reset (Settings > System):** type RESET, then press the red button. It deletes the settings file, cameras and uploaded stills from this computer (the `.stagetrellis` folder in your home folder, plus the older `.command-hub` folder if it exists), wipes saved layouts, presets, transition choices and the Agreement acceptance from the browser, and closes the program. Pop-out windows say goodbye too. The next start shows the Agreement again. It does not change anything inside your ATEM or cameras.
- Settings now live in `.stagetrellis` in your home folder (older settings are copied over once on first start).
