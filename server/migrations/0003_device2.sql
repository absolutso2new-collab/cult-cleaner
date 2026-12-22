-- Второй идентификатор устройства (хэш UUID BIOS): устройство узнаётся, если совпал любой из двух.
-- Старые строки остаются с NULL и дополняются при ближайшем обращении клиента.
ALTER TABLE activations ADD COLUMN hwid2_hash TEXT;
CREATE INDEX idx_activations_hwid2 ON activations(hwid2_hash);
