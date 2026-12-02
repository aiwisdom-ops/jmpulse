import * as path from 'node:path';
import { CfnOutput, Duration, Stack, StackProps } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3assets from 'aws-cdk-lib/aws-s3-assets';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as cr from 'aws-cdk-lib/custom-resources';
import { Construct } from 'constructs';
import type { PulseDataStack } from './data-stack.js';

export interface PulseAppStackProps extends StackProps {
  data: PulseDataStack;
  /** Custom domain for production, e.g. pulse.example.com. Needs certificateArn too. */
  domainName?: string;
  /** ACM certificate in us-east-1 covering domainName. */
  certificateArn?: string;
}

/**
 * One EC2 server (nginx serves the React build and proxies /api to FastAPI) in a private subnet,
 * published through CloudFront with a VPC origin. Code ships as a release bundle (npm run bundle).
 */
export class PulseAppStack extends Stack {
  constructor(scope: Construct, id: string, props: PulseAppStackProps) {
    super(scope, id, props);
    const { data } = props;
    if (!!props.domainName !== !!props.certificateArn) {
      throw new Error('Pass both domainName and certificateArn, or neither.');
    }

    // ---- Release bundle: backend, built frontend, SQL and server scripts (built by scripts/bundle.mjs).
    const release = new s3assets.Asset(this, 'Release', { path: path.join(import.meta.dirname, '..', 'build', 'release') });
    const releaseParam = new ssm.StringParameter(this, 'ReleaseUri', {
      parameterName: '/pulse/release-uri',
      description: 'S3 location of the PULSE release the server installs',
      stringValue: release.s3ObjectUrl,
    });

    // ---- Server
    const userData = ec2.UserData.forLinux();
    const conf = [
      `AWS_DEFAULT_REGION=${this.region}`,
      `RELEASE_PARAM=${releaseParam.parameterName}`,
      `DB_HOST=${data.db.dbInstanceEndpointAddress}`,
      `DB_PORT=${data.db.dbInstanceEndpointPort}`,
      'DB_NAME=pulse',
      `DB_MASTER_SECRET_ARN=${data.db.secret!.secretArn}`,
      `DB_APP_SECRET_ARN=${data.appDbSecret.secretArn}`,
      `FIELD_KEY_SECRET_ARN=${data.fieldKeySecret.secretArn}`,
      `INITIAL_PASSWORD_SECRET_ARN=${data.initialPasswordSecret.secretArn}`,
    ].join('\n');
    userData.addCommands(
      'set -euxo pipefail',
      'dnf install -y nginx python3.12 python3.12-pip postgresql16 jq unzip',
      'id pulse >/dev/null 2>&1 || useradd --system --home-dir /opt/pulse/home --create-home --shell /sbin/nologin pulse',
      'mkdir -p /etc/pulse /opt/pulse/bin /opt/pulse/releases',
      `cat > /etc/pulse/pulse.conf <<'EOF'\n${conf}\nEOF`,
      'chmod 644 /etc/pulse/pulse.conf',
      // pulse-update downloads the current release and runs its installer. Later deploys re-run it via SSM.
      `cat > /opt/pulse/bin/pulse-update <<'EOF'
#!/bin/bash
set -euo pipefail
set -a; . /etc/pulse/pulse.conf; set +a
uri=$(aws ssm get-parameter --name "$RELEASE_PARAM" --query Parameter.Value --output text)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
aws s3 cp "$uri" "$work/release.zip" --only-show-errors
unzip -q "$work/release.zip" -d "$work/release"
bash "$work/release/server/install.sh" "$work/release"
EOF`,
      'chmod 755 /opt/pulse/bin/pulse-update',
      '/opt/pulse/bin/pulse-update',
    );

    const server = new ec2.Instance(this, 'Server', {
      instanceName: 'pulse-app',
      vpc: data.vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroup: data.appSecurityGroup,
      // 2 vCPU / 2 GiB Graviton: two API workers plus nginx for 50+ users. Standard credits: no surplus charges.
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.SMALL),
      creditSpecification: ec2.CpuCredits.STANDARD,
      machineImage: ec2.MachineImage.latestAmazonLinux2023({ cpuType: ec2.AmazonLinuxCpuType.ARM_64, cachedInContext: true }),
      requireImdsv2: true,
      ssmSessionPermissions: true,       // Session Manager access; no SSH port, no key pair
      blockDevices: [{
        deviceName: '/dev/xvda',
        volume: ec2.BlockDeviceVolume.ebs(20, { encrypted: true, volumeType: ec2.EbsDeviceVolumeType.GP3 }),
      }],
      userData,
    });
    server.node.addDependency(releaseParam);
    release.grantRead(server.role);
    releaseParam.grantRead(server.role);
    for (const s of [data.db.secret!, data.appDbSecret, data.fieldKeySecret, data.initialPasswordSecret]) {
      s.grantRead(server.role);
    }

    // On later deploys, a changed release bundle tells the running server to install it (SSM Run Command).
    // The first install happens from user data, so creating this resource only reads the parameter.
    const sendCommand: cr.AwsSdkCall = {
      service: 'SSM',
      action: 'sendCommand',
      parameters: {
        DocumentName: 'AWS-RunShellScript',
        InstanceIds: [server.instanceId],
        Comment: `PULSE release ${release.assetHash}`.slice(0, 100),
        Parameters: { commands: ['/opt/pulse/bin/pulse-update'], executionTimeout: ['1800'] },
      },
      physicalResourceId: cr.PhysicalResourceId.of('pulse-release'),
    };
    const deploy = new cr.AwsCustomResource(this, 'InstallRelease', {
      onCreate: {
        service: 'SSM',
        action: 'getParameter',
        parameters: { Name: releaseParam.parameterName },
        physicalResourceId: cr.PhysicalResourceId.of('pulse-release'),
      },
      onUpdate: sendCommand,
      policy: cr.AwsCustomResourcePolicy.fromStatements([
        new iam.PolicyStatement({
          actions: ['ssm:SendCommand'],
          resources: [
            this.formatArn({ service: 'ec2', resource: 'instance', resourceName: server.instanceId }),
            this.formatArn({ service: 'ssm', account: '', resource: 'document', resourceName: 'AWS-RunShellScript' }),
          ],
        }),
        new iam.PolicyStatement({ actions: ['ssm:GetParameter'], resources: [releaseParam.parameterArn] }),
      ]),
      installLatestAwsSdk: false,
    });
    deploy.node.addDependency(server);

    // ---- CloudFront: HTTPS for users; reaches the private server through a VPC origin.
    const origin = origins.VpcOrigin.withEc2Instance(server, {
      vpcOriginName: 'pulse-app',
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
      httpPort: 80,
      readTimeout: Duration.seconds(60),
    });
    const dynamic: cloudfront.BehaviorOptions = {
      origin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
      compress: true,
    };
    const distribution = new cloudfront.Distribution(this, 'Cdn', {
      comment: 'PULSE web app and API',
      // Pages and index.html: never cached, so a new release shows at once.
      defaultBehavior: { ...dynamic, allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD },
      additionalBehaviors: {
        '/api/*': { ...dynamic, allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL },
        // Vite assets have content hashes in their names, so they can be cached for a long time.
        '/assets/*': {
          origin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
          responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
          compress: true,
        },
      },
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      ...(props.domainName && props.certificateArn ? {
        domainNames: [props.domainName],
        certificate: acm.Certificate.fromCertificateArn(this, 'Certificate', props.certificateArn),
      } : {}),
    });

    new CfnOutput(this, 'Url', { value: `https://${props.domainName ?? distribution.distributionDomainName}` });
    new CfnOutput(this, 'ServerInstanceId', { value: server.instanceId });
    new CfnOutput(this, 'InitialPasswordSecret', { value: data.initialPasswordSecret.secretName });
  }
}
