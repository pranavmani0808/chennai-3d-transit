[out:json][timeout:120];
(
  nwr["railway"~"^(station|halt)$"]["name:ta"](12.55,79.55,13.62,80.60);
  node["place"]["name:ta"](12.55,79.55,13.62,80.60);
);
out center qt;
