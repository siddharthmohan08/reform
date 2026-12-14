# reFORM

Turns a phone scan of your hand and forearm into a wrist splint that prints flat and is formed to your hand in hot water.

**Use it:** https://siddharthmohan08.github.io/reform/

## How it works

1. **Scan.** Load an OBJ, STL, PLY or GLB scan of your hand and forearm, from mid-forearm past the knuckles. The scan is processed in your browser and never uploaded.
2. **Fit.** reFORM finds the arm's axis, the wrist and the thumb. You can move the wrist line, turn the palm direction, move the thumb opening, and enter a tape measurement of your wrist to set the true scale.
3. **Splint.** Choose the material (PLA, PCL or PETG), how much load it has to take, the lengths, how far it wraps, the thumb opening and the vents. Each splint is checked for bending across the wrist and made only as thick as it needs to be. The thumb opening is cut where the scan shows the thumb meets the splint.
4. **Print.** Download a zip with the flat STL, a 1:1 paper template to check the fit first, and a guide to forming it.

## How the splint holds the wrist

It is a palm-side splint, shaped the way hand therapists make them:

- **Palm piece** reaches about 45% of the way from wrist to fingertip, short of the crease where the knuckles bend. If the scan shows your fingers curled over it, it is cut back around them.
- **Wrap** is 70% of the way round at the wrist, where it controls the joint, 50% over the palm and 40% at the elbow end.
- **Four straps**: two on the forearm, one just above the wrist, and one across the back of the hand that holds the hand down on the palm piece.
- **One solid piece**, with no part narrower than 8 mm. Each strap slot keeps 9 mm of material between it and the edge.
- **Strength check**: bending across the wrist, and the strap pulling on the material beside each slot.
- **Air channels** (optional, under Vents): 2 mm ridges on the skin side, 18 mm apart, run along the arm. They hold the shell off the skin so air and sweat can move along the channels and out at the ends. The shell is made 2 mm bigger to make room for them. The file is laid out ridges up, so it prints without supports. The ridges add about 10 minutes, so with channels a splint takes longer than 45 minutes.

## Bends, doesn't stretch

Printed plastic is hard to stretch once it is soft, so the flat part is shaped to wrap your arm mostly by bending. reFORM takes the formed shell and finds the flat shape that needs the least stretch anywhere (as-rigid-as-possible flattening on a 4 mm grid). Where the side edges would still have to stretch or squeeze more than 5%, it cuts up to six relief cuts in from the edge, each ending in a round hole so it can't tear further. A cut either closes up as the side wraps, or opens into a V where the edge needs more room than the plastic has. Each strap slot keeps a solid 9 mm ring that no cut or vent hole can reach, so a slot can never open to the edge. Cuts are only kept if the wrist still passes the strength check and the part still prints in time.

On the test scan, 95% of the part needs about 7% stretch or less, down from 21% with a plain unrolled pattern. The rest is where the arm curves two ways at once, such as muscle shapes along the forearm. Edge cuts can't remove that, so press those areas on while the plastic is hottest.

## Print time

By default every splint is designed to print in under 45 minutes. It starts at 2 mm thick. If that is too slow it is made thinner, but never thinner than a plate as stiff as the 3.2 mm low-temperature plastic hand therapists use (1.6 mm in PLA, which is about nine times stiffer). If it is still too slow, the forearm piece is shortened 10 mm at a time, down to 100 mm. You can turn the limit off.

The download includes a Bambu Studio project, `splint.3mf`, with all of these settings already in it, so it opens ready to slice. Sliced as downloaded, with no settings changed, a real scan's splint comes to 42.9 minutes.

The estimate is for a Bambu Lab X1 Carbon with a 0.4 mm nozzle and Bambu PLA Basic, using the **0.28mm Extra Draft @BBL X1C** process with **6 top and 6 bottom shell layers** so the part prints solid. It was fitted to 27 Bambu Studio slices from 1.6 to 2.5 mm thick, and matches solid splints to within about a minute. A real scan slices to 43.5 minutes and the example hand to 41.1. Bambu Studio's time leaves out the printer's warm-up and bed levelling.

## Run it on your own computer

The page needs a local web server, because it does its work in a background worker:

```
python -m http.server 8001
```

Then open http://localhost:8001. On Windows, double-click `Start reFORM.bat`.

## Safety

This is a self-made splint, not a medical device. If you are injured, ask your doctor or hand therapist before wearing one. Take it off at once if your fingers tingle, go numb, change colour or swell more.
