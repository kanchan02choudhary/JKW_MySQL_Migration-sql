-- JKW Textiles e-commerce tables. Safe to run repeatedly: only CREATE TABLE IF NOT EXISTS and
-- INSERT IGNORE. No existing table is altered or dropped and no existing row is changed.
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS `product_pricing` (
  `product_id` CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `price` DECIMAL(12,2) NOT NULL,
  `sale_price` DECIMAL(12,2) NULL,
  `price_unit` VARCHAR(10) NOT NULL DEFAULT 'meter',
  `moq` DECIMAL(10,2) NOT NULL DEFAULT 1,
  `buy_enabled` TINYINT(1) NOT NULL DEFAULT 0,
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`product_id`),
  CONSTRAINT `fk_pricing_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Keeps any price already stored on a product. Buy Now stays OFF until an admin enables it.
INSERT IGNORE INTO `product_pricing` (`product_id`, `price`, `sale_price`)
SELECT `id`, `price`, IF(`sale_price` > 0 AND `sale_price` < `price`, `sale_price`, NULL) FROM `products` WHERE `price` > 0;

CREATE TABLE IF NOT EXISTS `orders` (
  `id` CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `order_number` VARCHAR(32) NOT NULL,
  `user_id` CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `checkout_key` VARCHAR(64) NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'placed',
  `payment_status` VARCHAR(20) NOT NULL DEFAULT 'pending',
  `refund_status` VARCHAR(20) NOT NULL DEFAULT 'none',
  `subtotal` DECIMAL(12,2) NOT NULL,
  `delivery_charge` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `total` DECIMAL(12,2) NOT NULL,
  `customer_name` VARCHAR(191) NOT NULL,
  `customer_email` VARCHAR(191) NOT NULL,
  `customer_phone` VARCHAR(20) NOT NULL,
  `address` VARCHAR(1000) NOT NULL,
  `city` VARCHAR(100) NOT NULL,
  `state` VARCHAR(100) NOT NULL,
  `pincode` VARCHAR(10) NOT NULL,
  `notes` VARCHAR(1000) NOT NULL DEFAULT '',
  `razorpay_order_id` VARCHAR(64) NULL,
  `razorpay_payment_id` VARCHAR(64) NULL,
  `cancel_reason` VARCHAR(500) NULL,
  `cancelled_by` VARCHAR(10) NULL,
  `stock_deducted` TINYINT(1) NOT NULL DEFAULT 0,
  `stock_restored` TINYINT(1) NOT NULL DEFAULT 0,
  `paid_at` DATETIME(3) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_orders_number` (`order_number`),
  UNIQUE KEY `uq_orders_checkout` (`user_id`, `checkout_key`),
  UNIQUE KEY `uq_orders_rzp_order` (`razorpay_order_id`),
  UNIQUE KEY `uq_orders_rzp_payment` (`razorpay_payment_id`),
  KEY `idx_orders_status` (`status`, `created_at`),
  KEY `idx_orders_payment` (`payment_status`, `created_at`),
  CONSTRAINT `fk_orders_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `order_items` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `order_id` CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `product_id` CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NULL,
  `product_name` VARCHAR(1024) NOT NULL,
  `colour` VARCHAR(191) NOT NULL DEFAULT '',
  `image_url` VARCHAR(2048) NOT NULL DEFAULT '',
  `price_unit` VARCHAR(10) NOT NULL,
  `unit_price` DECIMAL(12,2) NOT NULL,
  `quantity` DECIMAL(10,2) NOT NULL,
  `line_total` DECIMAL(12,2) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_items_order` (`order_id`),
  CONSTRAINT `fk_items_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_items_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `payments` (
  `razorpay_payment_id` VARCHAR(64) NOT NULL,
  `order_id` CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `razorpay_order_id` VARCHAR(64) NOT NULL,
  `amount` DECIMAL(12,2) NOT NULL,
  `status` VARCHAR(20) NOT NULL,
  `method` VARCHAR(40) NULL,
  `error` VARCHAR(500) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`razorpay_payment_id`),
  KEY `idx_payments_order` (`order_id`),
  CONSTRAINT `fk_payments_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `order_status_history` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `order_id` CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `status` VARCHAR(30) NOT NULL,
  `note` VARCHAR(500) NOT NULL DEFAULT '',
  `changed_by` VARCHAR(20) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `idx_history_order` (`order_id`),
  CONSTRAINT `fk_history_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `refunds` (
  `id` CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `order_id` CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `razorpay_payment_id` VARCHAR(64) NOT NULL,
  `razorpay_refund_id` VARCHAR(64) NULL,
  `amount` DECIMAL(12,2) NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'initiating',
  `reason` VARCHAR(500) NOT NULL DEFAULT '',
  `error` VARCHAR(500) NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_refunds_rzp` (`razorpay_refund_id`),
  KEY `idx_refunds_order` (`order_id`),
  CONSTRAINT `fk_refunds_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `email_outbox` (
  `id` INT UNSIGNED NOT NULL AUTO_INCREMENT,
  `dedupe_key` VARCHAR(150) NOT NULL,
  `order_id` CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NULL,
  `recipient` VARCHAR(191) NOT NULL,
  `subject` VARCHAR(255) NOT NULL,
  `html` MEDIUMTEXT NOT NULL,
  `status` VARCHAR(10) NOT NULL DEFAULT 'pending',
  `attempts` INT NOT NULL DEFAULT 0,
  `next_attempt_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `last_error` VARCHAR(500) NULL,
  `updated_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_email_dedupe` (`dedupe_key`),
  KEY `idx_email_pending` (`status`, `next_attempt_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
