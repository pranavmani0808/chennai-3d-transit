[out:json][timeout:170];
(
  nwr["railway"="platform"](12.60,79.50,13.60,80.36);
  nwr["public_transport"="platform"]["train"="yes"](12.60,79.50,13.60,80.36);
  node["railway"~"^(signal|station|halt|stop|level_crossing|buffer_stop|switch)$"](12.60,79.50,13.60,80.36);
  way["railway"="rail"]["service"~"yard|siding|spur"](12.60,79.50,13.60,80.36);
  way["building"~"^(train_station|roof)$"](12.60,79.50,13.60,80.36);
  way["highway"="footway"]["bridge"="yes"](12.60,79.50,13.60,80.36);
  node["highway"="bus_stop"](12.60,79.60,13.52,80.36);
  nwr["amenity"="shelter"](12.60,79.60,13.52,80.36);
);
out geom qt;
