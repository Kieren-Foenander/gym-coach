-- Two requests at once may both make a pair; the first one kept wins and both read it back.
INSERT INTO push_keys (id, public_key, private_key) VALUES (1, :publicKey, :privateKey)
ON CONFLICT (id) DO NOTHING
