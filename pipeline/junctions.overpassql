[out:json][timeout:170];
way["highway"~"^(motorway|trunk|primary|secondary|tertiary)_link$"](12.60,79.60,13.52,80.36);
out geom qt;
node["highway"~"^(crossing|traffic_signals)$"](12.60,79.60,13.52,80.36);
out qt;
