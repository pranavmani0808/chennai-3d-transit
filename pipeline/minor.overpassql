[out:json][timeout:300];
(
  way["highway"~"^(residential|unclassified|living_street|busway|road)$"]["access"!~"^(no|private)$"](12.60,79.60,13.52,80.36);
  way["highway"="service"]["service"!~"^(driveway|parking_aisle|drive-through)$"](12.60,79.60,13.52,80.36);
);
out geom qt;
