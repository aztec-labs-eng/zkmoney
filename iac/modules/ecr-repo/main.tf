# Per-service ECR repository.
#
# Deliberately a separate module from ecs-service so the repo outlives
# service module rewrites — destroying an ecs-service should not delete
# the image history.

resource "aws_ecr_repository" "this" {
  name                 = var.name
  image_tag_mutability = var.image_tag_mutability
  force_delete         = false

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "AES256"
  }

  tags = var.tags
}

resource "aws_ecr_lifecycle_policy" "this" {
  repository = aws_ecr_repository.this.name

  # Single catch-all rule: "*" matches every tag, so a low-deploy-cadence
  # service's only live image can be evicted by a noisy sibling. Floor:
  # ~6 services × ~5 deploys/week × ~4 weeks = ~120 images; default 500
  # gives ~4× headroom. Future shape: caller passes per-prefix patterns
  # (e.g. ["fees-*", "ens-gateway-*", ...]) to scope retention per service.
  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Keep last ${var.keep_image_count} tagged images"
        selection = {
          tagStatus      = "tagged"
          tagPatternList = var.tag_pattern_list
          countType      = "imageCountMoreThan"
          countNumber    = var.keep_image_count
        }
        action = { type = "expire" }
      },
      {
        rulePriority = 2
        description  = "Expire untagged images after 1 day"
        selection = {
          tagStatus   = "untagged"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = 1
        }
        action = { type = "expire" }
      },
    ]
  })
}
