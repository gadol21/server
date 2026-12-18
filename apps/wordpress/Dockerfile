# syntax=docker/dockerfile:1
# WordPress (Apache + PHP 8.3) with raised PHP/Apache upload and execution limits
# for large media and ~1 GB site migration imports.
# Built natively on the target architecture (ubuntu-24.04-arm for the arm64 Oracle VM).

FROM wordpress:7.2-php8.3-apache

COPY php-uploads.ini /usr/local/etc/php/conf.d/uploads.ini
COPY apache-limits.conf /etc/apache2/conf-available/uploads-limit.conf
RUN a2enconf uploads-limit && apache2ctl -t

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD php -r 'exit(@fsockopen("127.0.0.1", 80, $e, $s, 2) ? 0 : 1);'
