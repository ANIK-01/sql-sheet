-- MySQL dump 10.13  Distrib 8.0.36
/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
DROP TABLE IF EXISTS `users`;
CREATE TABLE `users` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(100) DEFAULT NULL COMMENT 'full name, first; last',
  `price` decimal(10,2) DEFAULT '0.00',
  `bio` text,
  PRIMARY KEY (`id`),
  KEY `idx_name` (`name`)
) ENGINE=InnoDB AUTO_INCREMENT=4 DEFAULT CHARSET=utf8mb4;
LOCK TABLES `users` WRITE;
INSERT INTO `users` VALUES (1,'O\'Brien',12.50,'line1\nline2; with semicolon'),(2,'Ana (Souza)',NULL,'back\\slash'),(3,'Li, Wei',0.00,'');
UNLOCK TABLES;
INSERT INTO `orders` (`id`,`user_id`,`note`) VALUES (10,1,'first'),(11,2,'it''s ok');
