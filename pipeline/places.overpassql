[out:json][timeout:180][bbox:12.80,80.00,13.25,80.36];
(
  nwr[place~"^(suburb|neighbourhood|quarter|town|village|locality)$"][name];
  nwr[natural=beach][name];
  nwr[tourism~"^(attraction|museum|zoo|theme_park|aquarium|gallery)$"][name];
  nwr[amenity~"^(hospital|university|college|bus_station|theatre|marketplace|courthouse|library)$"][name];
  nwr[amenity=place_of_worship][name][wikidata];
  nwr[amenity=cinema][name];
  nwr[shop=mall][name];
  nwr[leisure~"^(stadium|park)$"][name];
  nwr[railway=station][name];
  nwr[office=it][name][wikidata];
  nwr[historic][name];
  nwr[aeroway=terminal][name];
);
out tags center;
