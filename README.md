# reFORM

Turns a phone scan of your hand and forearm into a wrist splint that prints flat and is formed to your hand in hot water.

**Use it:** https://siddharthmohan08.github.io/reform/

## How it works

1. **Scan.** Load an OBJ, STL, PLY or GLB scan of your hand and forearm, from mid-forearm past the knuckles. The scan is processed in your browser and never uploaded.
2. **Fit.** reFORM finds the arm's axis, the wrist and the thumb. You can move the wrist line, turn the palm direction, move the thumb opening, and enter a tape measurement of your wrist to set the true scale.
3. **Splint.** Choose the material (PLA, PCL or PETG), how much load it has to take, the lengths, how far it wraps, the thumb opening and the vents. Each splint is checked for bending across the wrist and made only as thick as it needs to be. The thumb opening is cut where the scan shows the thumb meets the splint.
4. **Print.** Download a zip with the flat STL, a 1:1 paper template to check the fit first, and a guide to forming it.

## Print time

By default every splint is designed to print in under 45 minutes, as one solid piece with no part narrower than 8 mm. It wraps 60% of the way around at the wrist, where it has to grip, tapering to 50% at the elbow end, and is as thin as the bending check allows (2 mm at the least). If a design would still take too long, the forearm piece is shortened 10 mm at a time, down to 100 mm. You can turn the limit off, or add ventilation holes.

The estimate is for a Bambu Lab X1 Carbon with a 0.4 mm nozzle and Bambu PLA Basic, using the **0.28mm Extra Draft @BBL X1C** process with **6 top and 6 bottom shell layers** so the part prints solid. It was fitted to 21 Bambu Studio slices and matches them to within 1.7 minutes. A real scan slices to 41.1 minutes and the example hand to 42.3. Bambu Studio's time leaves out the printer's warm-up and bed levelling.

## Run it on your own computer

The page needs a local web server, because it does its work in a background worker:

```
python -m http.server 8001
```

Then open http://localhost:8001. On Windows, double-click `Start reFORM.bat`.

## Safety

This is a self-made splint, not a medical device. If you are injured, ask your doctor or hand therapist before wearing one. Take it off at once if your fingers tingle, go numb, change colour or swell more.
