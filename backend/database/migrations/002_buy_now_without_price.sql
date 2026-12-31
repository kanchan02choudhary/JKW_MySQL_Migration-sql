-- Lets "Enable Buy Now" be saved for a product that has no price yet (price stays NULL, never 0).
-- Safe to run repeatedly. No rows are changed; existing prices and Buy Now settings are kept.
ALTER TABLE `product_pricing` MODIFY `price` DECIMAL(12,2) NULL;
