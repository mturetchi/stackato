#!/bin/sh
set -eu
psql -v ON_ERROR_STOP=1 --username postgres --dbname postgres -v app_password="$APP_PASSWORD" <<'SQL'
CREATE ROLE knowledge LOGIN PASSWORD :'app_password' NOSUPERUSER NOBYPASSRLS;
CREATE DATABASE knowledge OWNER knowledge;
SQL
