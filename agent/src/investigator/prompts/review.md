Before this is accepted, review it as a skeptical colleague would. For each cause you marked `supported`:
1. Which query result shows the mechanism itself, and not only a symptom? Look at the result again.
2. Which other cause would produce exactly the same results? Which query result contradicts that cause? If the telemetry that could contradict it is missing, that cause is `open`.
3. Does the problem last until the end of the window, or did it end by itself within seconds?
4. Is any slowness or error left that this cause does not explain?

Run another query if it can settle a question. Then call `conclude` again, with the same verdict if it holds, or with a corrected one.
