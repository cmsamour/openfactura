{{/* Nombre corto del chart. */}}
{{- define "openfactura.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/* Nombre completo de los recursos. */}}
{{- define "openfactura.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "openfactura.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{ include "openfactura.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "openfactura.selectorLabels" -}}
app.kubernetes.io/name: {{ include "openfactura.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/* Imagen con tag; por defecto, la appVersion del chart. */}}
{{- define "openfactura.image" -}}
{{- printf "%s:%s" .Values.image.repository (default .Chart.AppVersion .Values.image.tag) }}
{{- end }}

{{/* Secret con las claves de secretos: el existente o el que crea el chart. */}}
{{- define "openfactura.secretName" -}}
{{- default (include "openfactura.fullname" .) .Values.secrets.existingSecret }}
{{- end }}

{{/* PVC del estado de D1: el existente o el que crea el chart. */}}
{{- define "openfactura.claimName" -}}
{{- default (printf "%s-state" (include "openfactura.fullname" .)) .Values.persistence.existingClaim }}
{{- end }}
