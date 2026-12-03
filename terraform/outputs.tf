output "instance_id" {
  description = "The ID of the provisioned Linux Gateway LPAR"
  value       = ibm_pi_instance.linux_gateway.instance_id
}

output "instance_status" {
  description = "Status of the Linux Gateway LPAR"
  value       = ibm_pi_instance.linux_gateway.status
}

output "public_ip" {
  description = "Public IP address of the Linux Gateway"
  value       = [for net in ibm_pi_instance.linux_gateway.pi_network : net.external_ip if try(net.external_ip, "") != ""][0]
}

output "private_ip" {
  description = "Private IP on sub-1 connecting to ibm-test-1"
  value       = [for net in ibm_pi_instance.linux_gateway.pi_network : net.ip_address if try(net.external_ip, "") == ""][0]
}

output "web_console_url" {
  description = "Browser-accessible URL for IBM i 5250 Console"
  value       = "https://${[for net in ibm_pi_instance.linux_gateway.pi_network : net.external_ip if try(net.external_ip, "") != ""][0]}"
}
