variable "ibmcloud_api_key" {
  description = "IBM Cloud API Key (provide via terraform.tfvars or TF_VAR_ibmcloud_api_key)"
  type        = string
  sensitive   = true
}

variable "ibmcloud_region" {
  description = "IBM Cloud Region for IAM and Resource Groups"
  type        = string
  default     = "us-south"
}

variable "power_zone" {
  description = "IBM Cloud PowerVS Data Center Zone (e.g., dal10, dal12, us-east)"
  type        = string
  default     = "dal12"
}

variable "resource_group_name" {
  description = "IBM Cloud Resource Group Name"
  type        = string
}

variable "power_workspace_guid" {
  description = "IBM Cloud PowerVS Workspace GUID"
  type        = string
}

variable "vm_name" {
  description = "Virtual Server Instance Name for the IBM i Linux Web Gateway"
  type        = string
  default     = "ibmi-web-gateway"
}

variable "image_id" {
  description = "CentOS Stream 9 or RHEL 9 (ppc64le) Image ID in your PowerVS workspace"
  type        = string
}

variable "sys_type" {
  description = "Power System Server Type (e.g., s1022, s1122, e1080)"
  type        = string
  default     = "s1122"
}

variable "processors" {
  description = "Allocated shared core processors"
  type        = string
  default     = "0.5"
}

variable "memory" {
  description = "Allocated memory in GB"
  type        = string
  default     = "8"
}

variable "proc_type" {
  description = "Processor type (shared, dedicated, or capped)"
  type        = string
  default     = "shared"
}

variable "storage_pool" {
  description = "Storage Pool name in your PowerVS zone"
  type        = string
}

variable "storage_tier" {
  description = "Storage Tier (tier1 or tier3)"
  type        = string
  default     = "tier3"
}

variable "ssh_key_name" {
  description = "SSH Key Name in your PowerVS workspace (reused if ssh_public_key_path is empty, or created if ssh_public_key_path is set)"
  type        = string
}

variable "ssh_public_key_path" {
  description = "Optional local path to an SSH public key (.pub) for Terraform to auto-register in PowerVS (e.g., ~/.ssh/ibmi-gw-key.pub). Leave empty to reuse an existing PowerVS key."
  type        = string
  default     = ""
}

variable "ssh_private_key_path" {
  description = "Optional local path to the matching SSH private key used by deploy_gateway.sh (e.g., ~/.ssh/ibmi-gw-key). Defaults to ~/.ssh/<ssh_key_name>."
  type        = string
  default     = ""
}

variable "private_network_id" {
  description = "Existing PowerVS Private Subnet ID where your IBM i LPAR workloads co-exist (required)"
  type        = string
}

variable "enable_public_ip" {
  description = "Whether to attach a public PowerVS network and assign a public IP to the gateway (false = enterprise private-only mode recommended)"
  type        = bool
  default     = false
}

variable "public_network_id" {
  description = "PowerVS Public Subnet ID (required ONLY when enable_public_ip = true)"
  type        = string
  default     = ""
}

variable "ibmi_target_ip" {
  description = "Default IBM i LPAR Private IP (additional LPARs are managed in /admin -> IBM i LPARs)"
  type        = string
  default     = "192.168.1.100"
}

variable "install_acs" {
  description = "Pre-stage IBM ACS desktop VNC sandbox template during VM provisioning"
  type        = bool
  default     = true
}

variable "install_vscode" {
  description = "Pre-install VS Code (code-server) and IBM i extensions during VM provisioning"
  type        = bool
  default     = true
}

variable "install_browser" {
  description = "Pre-install isolated Linux Firefox desktop sandbox during VM provisioning"
  type        = bool
  default     = true
}

variable "gateway_admin_user" {
  description = "Dedicated non-root Linux service & gateway administrator username (member of gw-admin)"
  type        = string
  default     = "gwadmin"
}

variable "gateway_admin_password" {
  description = "Password for the Linux gateway administrator account (set via terraform.tfvars or TF_VAR_gateway_admin_password)"
  type        = string
  sensitive   = true
}
